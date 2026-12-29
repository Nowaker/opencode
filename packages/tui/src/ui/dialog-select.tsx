import {
  InputRenderable,
  RGBA,
  ScrollBoxRenderable,
  TextAttributes,
  type KeyEvent,
  type MouseEvent,
  type Renderable,
  type TextRenderable,
} from "@opentui/core"
import type { Binding } from "@opentui/keymap"
import { useTheme, selectedForeground, weakerText } from "../context/theme"
import { entries, filter, flatMap, groupBy, pipe } from "remeda"
import { batch, createEffect, createMemo, createSignal, For, Show, type JSX, on, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { useTerminalDimensions } from "@opentui/solid"
import * as fuzzysort from "fuzzysort"
import { isDeepEqual } from "remeda"
import { isClick } from "./click"
import { dialogWidth, useDialog, type DialogContext } from "./dialog"
import { Locale } from "../util/locale"
import { getScrollAcceleration } from "../util/scroll"
import { stringWidth } from "../util/tool-input"
import { useTuiConfig } from "../config"
import { formatKeyBindings, useBindings, useKeymapSelector } from "../keymap"
import { DialogAlert } from "./dialog-alert"
import { describe, localizeText, record, timeUnder, type ShownTime } from "./in-text-time"

export interface DialogSelectProps<T> {
  title: string
  titleView?: JSX.Element
  placeholder?: string
  footer?: JSX.Element
  emptyView?: JSX.Element
  options: DialogSelectOption<T>[]
  flat?: boolean
  ref?: (ref: DialogSelectRef<T>) => void
  onMove?: (option: DialogSelectOption<T>) => void
  onFilter?: (query: string) => void
  onSelect?: (option: DialogSelectOption<T>) => void
  skipFilter?: boolean
  renderFilter?: boolean
  locked?: boolean
  preserveSelection?: boolean
  /**
   * Puts the cursor on the first match as soon as the filter changes, so an Enter typed right behind it takes that one.
   * Until someone moves the cursor or types, it follows `current`. When only the options change, it stays on its value;
   * while that is gone, it is on the first row, and the next Enter takes nothing, as it may have been meant for the
   * row that was there.
   */
  selectFirstMatch?: boolean
  /** Keeps the row of an option object that is still listed after the filter changed, instead of drawing it anew. */
  keepRows?: boolean
  /** Puts the footer's actions below one another where they do not fit side by side, instead of squeezing them. */
  stackActions?: boolean
  // Filter text and cursor row the dialog opens with, e.g. when returning to it. `current` still marks the
  // active value; the cursor is only where the user had browsed to.
  initialFilter?: string
  initialCursor?: T
  actions?: DialogSelectAction<T>[]
  footerHints?: {
    title: string
    label: string
    side?: "left" | "right"
  }[]
  bindings?: readonly Binding<Renderable, KeyEvent>[]
  current?: T
}

export type DialogSelectAction<T> = {
  command: string
  title: string
  side?: "left" | "right"
  hidden?: boolean
  disabled?: boolean | ((option: DialogSelectOption<T> | undefined) => boolean)
} & (
  | { scope?: "option"; onTrigger: (option: DialogSelectOption<T>) => void }
  // Acts on the dialog as a whole, so it also runs when no row is selected, e.g. a filter matching nothing.
  | { scope: "dialog"; onTrigger: (option: DialogSelectOption<T> | undefined) => void }
)

export interface DialogSelectOption<T = any> {
  title: string
  titleView?: JSX.Element
  value: T
  description?: string
  /** Keeps the description weaker than the title on the highlighted row too: fainter where the theme allows it, and never bold. */
  dimDescription?: boolean
  details?: string[]
  footer?: JSX.Element | string
  titleWidth?: number
  truncateTitle?: boolean | "left"
  // Draws the times written in `title` on the viewer's clock; `title` stays as written for the filter
  // and the actions, a copy of the row gives it back, and a click on a time says what it was.
  localizeTitle?: boolean
  category?: string
  categoryView?: JSX.Element
  disabled?: boolean
  bg?: RGBA
  gutter?: () => JSX.Element
  margin?: JSX.Element
  /** Draws the row's line itself, in place of the title, the description and the footer. */
  draw?: (row: DialogSelectRow) => JSX.Element
  onSelect?: (ctx: DialogContext) => void
}

/** The line an option with `draw` draws on; read it reactively, as it changes with the cursor and the terminal. */
export type DialogSelectRow = {
  readonly columns: number
  /** `dimmed` is the cursor's row while an action of the footer has the focus. */
  readonly state: "plain" | "highlighted" | "dimmed"
  readonly color: RGBA
  readonly weakColor: RGBA
}

export type DialogSelectRef<T> = {
  filter: string
  filtered: DialogSelectOption<T>[]
  moveTo(value: T): void
}

export function DialogSelect<T>(props: DialogSelectProps<T>) {
  type Action = NonNullable<DialogSelectProps<T>["actions"]>[number]
  type FooterHint = NonNullable<DialogSelectProps<T>["footerHints"]>[number]
  type VisibleAction = (Action & { label: string }) | FooterHint

  const dialog = useDialog()
  const { theme } = useTheme()
  const tuiConfig = useTuiConfig()
  const scrollAcceleration = createMemo(() => getScrollAcceleration(tuiConfig))

  const [store, setStore] = createStore({
    selected: 0,
    filter: props.initialFilter ?? "",
    input: "keyboard" as "keyboard" | "mouse",
  })
  const [focusedAction, setFocusedAction] = createSignal<number>()
  const actionFocused = createMemo(() => focusedAction() !== undefined)
  let selection: { value: T; category?: string } | undefined
  let resetSelection = false
  let visibilityGeneration = 0
  let restoringCursor = props.initialCursor !== undefined
  let selectionGone = false
  let cursorOwned = props.initialCursor !== undefined || !!props.initialFilter
  // The current value whose row the cursor was last put on.
  let followed: T | undefined

  createEffect(
    on(
      () => props.current,
      (current) => {
        if (current && !props.selectFirstMatch) {
          const currentIndex = flat().findIndex((opt) => isDeepEqual(opt.value, current))
          if (currentIndex >= 0) {
            setStore("selected", currentIndex)
            selection = flat()[currentIndex]
          }
        }
      },
    ),
  )

  let input: InputRenderable

  const actions = createMemo(() => props.actions ?? [])
  const shownActions = createMemo(() => actions().filter((item) => !item.hidden))
  const actionBindings = useKeymapSelector((keymap) =>
    keymap.getCommandBindings({
      visibility: "registered",
      commands: shownActions().map((item) => item.command),
    }),
  )

  const actionLabels = createMemo(() => {
    const labels = new Map<string, string>()

    for (const action of shownActions()) {
      const label = formatKeyBindings(actionBindings().get(action.command), tuiConfig)
      if (label) labels.set(action.command, label)
    }

    return labels
  })
  const visibleActions = createMemo(() => [
    ...shownActions()
      .map((item) => ({ ...item, label: actionLabels().get(item.command) ?? "" }))
      .filter((item) => item.label),
    ...(props.footerHints ?? []),
  ])
  const actionItems = createMemo(() =>
    visibleActions()
      .filter(isActionItem)
      .filter((item) => !isActionDisabled(item)),
  )

  createEffect(() => {
    const index = focusedAction()
    if (index !== undefined && index >= actionItems().length) setFocusedAction(undefined)
  })

  const filtered = createMemo(() => {
    if (props.skipFilter || props.renderFilter === false) return props.options.filter((x) => x.disabled !== true)
    const needle = store.filter.toLowerCase()
    const options = pipe(
      props.options,
      filter((x) => x.disabled !== true),
    )
    if (!needle) return options

    // prioritize title matches (weight: 2) over category matches (weight: 1).
    // users typically search by the item name, and not its category.
    const result = fuzzysort
      .go(needle, options, {
        keys: ["title", "category"],
        scoreFn: (r) => r[0].score * 2 + r[1].score,
      })
      .map((x) => x.obj)

    return result
  })

  // When the filter changes due to how TUI works, the mousemove might still be triggered
  // via a synthetic event as the layout moves underneath the cursor. This is a workaround to make sure the input mode remains keyboard
  // that the mouseover event doesn't trigger when filtering.
  createEffect(() => {
    filtered()
    setStore("input", "keyboard")
    setFocusedAction(undefined)
  })

  const flatten = createMemo(() => props.flat && store.filter.length > 0)

  const grouped = createMemo<[string, DialogSelectOption<T>[]][]>(() => {
    // No group for no matches, so a flat list shows its empty state instead of a blank.
    if (flatten()) return filtered().length ? [["", filtered()]] : []
    const result = pipe(
      filtered(),
      groupBy((x) => x.category ?? ""),
      // mapValues((x) => x.sort((a, b) => a.title.localeCompare(b.title))),
      entries(),
    )
    return result
  })

  // The groups as drawn: a group that is new draws all its rows anew, one kept only the rows that are new in it.
  const optionsByCategory = createMemo(() => new Map(grouped()))
  const groups = createMemo<{ category: string; options: () => DialogSelectOption<T>[] }[]>(
    (previous) =>
      grouped().map(
        ([category, options]) =>
          (props.keepRows ? previous.find((group) => group.category === category) : undefined) ?? {
            category,
            options: props.keepRows ? () => optionsByCategory().get(category) ?? [] : () => options,
          },
      ),
    [],
  )

  const flat = createMemo(() => {
    return pipe(
      grouped(),
      flatMap(([_, options]) => options),
    )
  })

  const rows = createMemo(() => {
    const headers = grouped().reduce((acc, [category], i) => {
      if (!category) return acc
      return acc + (i > 0 ? 2 : 1)
    }, 0)
    return flat().reduce((acc, option) => acc + 1 + (option.details?.length ?? 0), headers)
  })

  const dimensions = useTerminalDimensions()
  // At least the selected row, also in a terminal of 12 lines.
  const height = createMemo(() => Math.max(1, Math.min(rows(), Math.floor(dimensions().height / 2) - 6)))

  // The list and its rows are padded by 1 and 3 columns a side.
  const columns = createMemo(() => dialogWidth(dialog.size, dimensions().width) - 8)

  const selected = createMemo(() => flat()[store.selected])

  createEffect(
    on(
      () => props.options,
      () => {
        if (!props.preserveSelection) return
        if (resetSelection && store.filter.length > 0) {
          const option = flat()[0]
          if (!option) return
          setStore("selected", 0)
          selection = option
          return
        }
        if (!selection) {
          if (props.current !== undefined) {
            const index = flat().findIndex((option) => isDeepEqual(option.value, props.current))
            if (index >= 0) {
              setStore("selected", index)
              selection = flat()[index]
              return
            }
          }
          const option = selected()
          if (!option) return
          selection = option
          return
        }
        const previous = selection
        const index = flat().findIndex((option) => isDeepEqual(option.value, previous.value))
        if (index >= 0) {
          const option = flat()[index]
          const moved = index !== store.selected || option.category !== previous.category
          setStore("selected", index)
          selection = option
          if (!moved) return
          const value = option.value
          const generation = ++visibilityGeneration
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              if (generation !== visibilityGeneration) return
              if (!props.preserveSelection || store.filter.length > 0) return
              if (!isDeepEqual(selected()?.value, value)) return
              scrollToSelection(false)
            })
          })
          return
        }
        const next = Math.min(store.selected, flat().length - 1)
        if (next < 0) return
        setStore("selected", next)
        selection = flat()[next]
      },
    ),
  )
  onCleanup(() => {
    visibilityGeneration++
  })

  createEffect(
    on([() => store.filter, flat, () => props.current], ([filter, options, current], previous) => {
      if (!props.selectFirstMatch) return
      const find = (value: T | undefined) =>
        value === undefined ? -1 : options.findIndex((option) => isDeepEqual(option.value, value))
      if (previous && filter !== previous[0]) cursorOwned = true
      if (selection && filter === previous?.[0]) {
        // A new current value that is not listed yet is followed once it is.
        const next = cursorOwned || isDeepEqual(current, followed) ? -1 : find(current)
        if (next >= 0) {
          followed = current
          select(next)
        } else {
          // The value is remembered while it is gone, so the cursor is back on it as soon as it is.
          const kept = find(selection.value)
          selectionGone = kept < 0
          setStore("selected", Math.max(kept, 0))
        }
        const generation = ++visibilityGeneration
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (generation === visibilityGeneration) scrollToSelection(false)
          })
        })
        return
      }
      // A restored cursor wins its first pass over the first match and over `current`.
      const restored = restoringCursor ? find(props.initialCursor) : -1
      restoringCursor = false
      const listed = find(current)
      if (listed >= 0) followed = current
      select(restored >= 0 ? restored : filter.length > 0 ? 0 : Math.max(listed, 0))
      // The cursor is where it belongs, and a key can move it before the rows are drawn, so this only scrolls to it.
      const timer = setTimeout(() => scrollToSelection(true), 0)
      onCleanup(() => clearTimeout(timer))
    }),
  )

  createEffect(
    on([() => store.filter, () => props.current], ([filter, current]) => {
      if (props.selectFirstMatch) return
      if (filter.length > 0) resetSelection = true
      // A restored cursor wins its first pass over the first match and over `current`.
      const cursor = restoringCursor ? props.initialCursor : undefined
      restoringCursor = false
      // The restored row is selected at once, so an Enter before the deferred pass below lands on it; that pass
      // centers it once the rows are drawn.
      const restored = cursor === undefined ? -1 : flat().findIndex((opt) => isDeepEqual(opt.value, cursor))
      if (restored >= 0) moveTo(restored)
      // So is the first match, or Enter right after typing would take the row that now stands where the old one stood.
      else if (filter.length > 0) moveTo(0, false, false)
      setTimeout(() => {
        const cursorIndex = cursor === undefined ? -1 : flat().findIndex((opt) => isDeepEqual(opt.value, cursor))
        if (cursorIndex >= 0) return moveTo(cursorIndex, true)
        if (filter.length > 0) return moveTo(0, true, false)
        const currentIndex = current ? flat().findIndex((opt) => isDeepEqual(opt.value, current)) : -1
        if (currentIndex >= 0) return moveTo(currentIndex, true)
        // In a list one line high the heading over the first row would hide it.
        scrollToSelection(true)
      }, 0)
    }),
  )

  function move(direction: number) {
    if (props.locked) return
    if (flat().length === 0) return
    let next = store.selected + direction
    if (next < 0) next = flat().length - 1
    if (next >= flat().length) next = 0
    moveTo(next, true)
  }

  function moveTo(next: number, center = false, preserve = true) {
    cursorOwned = true
    select(next, preserve)
    scrollToSelection(center)
  }

  function select(next: number, preserve = true) {
    selectionGone = false
    setFocusedAction(undefined)
    setStore("selected", next)
    const option = selected()
    if (option) {
      selection = option
      resetSelection = !preserve
    }
    if (option) props.onMove?.(option)
  }

  function scrollToSelection(center: boolean, drawn = false) {
    if (!scroll || scroll.isDestroyed) return
    // Rows have no place before the first layout, which can come after the pass that opens the list.
    if (scroll.height === 0 && !drawn) {
      requestAnimationFrame(() => requestAnimationFrame(() => scrollToSelection(center, true)))
      return
    }
    let remaining = store.selected
    let index = 0
    // Locate the row by position because a unique renderable ID cannot currently be ensured.
    for (const [category, options] of grouped()) {
      if (category) index++
      if (remaining < options.length) {
        index += remaining
        break
      }
      index += options.length
      remaining -= options.length
    }
    const target = scroll.getChildren()[index]
    if (!target) return
    const y = target.y - scroll.y
    if (center) {
      const centerOffset = Math.floor(scroll.height / 2)
      scroll.scrollBy(y - centerOffset)
    } else {
      if (y >= scroll.height) {
        scroll.scrollBy(y - scroll.height + 1)
      }
      if (y < 0) {
        scroll.scrollBy(y)
        // Up to the heading over the first row, where both fit.
        if (index < scroll.height && isDeepEqual(flat()[0].value, selected()?.value)) {
          scroll.scrollTo(0)
        }
      }
    }
  }

  function submit() {
    if (props.locked) return
    setStore("input", "keyboard")
    const index = focusedAction()
    if (index !== undefined) {
      const item = actionItems()[index]
      if (item) triggerAction(item)
      return
    }
    // The first row is the chosen one from here on.
    if (selectionGone) {
      cursorOwned = true
      return select(store.selected)
    }
    const option = selected()
    if (!option) return
    option.onSelect?.(dialog)
    props.onSelect?.(option)
  }

  function moveAction(direction: 1 | -1) {
    if (props.locked) return
    const total = actionItems().length
    if (total === 0) return
    setFocusedAction((index) => {
      if (index === undefined) return direction === 1 ? 0 : total - 1
      const next = index + direction
      return next < 0 || next >= total ? undefined : next
    })
  }

  useBindings(() => {
    const visible = shownActions()

    return {
      commands: [
        {
          name: "dialog.select.prev",
          title: "Previous item",
          category: "Dialog",
          run() {
            setStore("input", "keyboard")
            move(-1)
          },
        },
        {
          name: "dialog.select.next",
          title: "Next item",
          category: "Dialog",
          run() {
            setStore("input", "keyboard")
            move(1)
          },
        },
        {
          name: "dialog.select.page_up",
          title: "Page up",
          category: "Dialog",
          run() {
            setStore("input", "keyboard")
            move(-10)
          },
        },
        {
          name: "dialog.select.page_down",
          title: "Page down",
          category: "Dialog",
          run() {
            setStore("input", "keyboard")
            move(10)
          },
        },
        {
          name: "dialog.select.home",
          title: "First item",
          category: "Dialog",
          run() {
            if (props.locked) return
            setStore("input", "keyboard")
            moveTo(0)
          },
        },
        {
          name: "dialog.select.end",
          title: "Last item",
          category: "Dialog",
          run() {
            if (props.locked) return
            setStore("input", "keyboard")
            moveTo(flat().length - 1)
          },
        },
        {
          name: "dialog.select.submit",
          title: "Select item",
          category: "Dialog",
          run: submit,
        },
        ...visible.map((item) => ({
          name: item.command,
          title: item.title,
          category: "Dialog",
          run() {
            triggerAction(item)
          },
        })),
      ],
      bindings: [
        ...tuiConfig.keybinds.gather("dialog.select", [
          "dialog.select.prev",
          "dialog.select.next",
          "dialog.select.page_up",
          "dialog.select.page_down",
          "dialog.select.home",
          "dialog.select.end",
          "dialog.select.submit",
        ]),
        ...visible.flatMap((item) => tuiConfig.keybinds.get(item.command)),
        ...(visible.length
          ? [
              {
                key: "tab",
                desc: "Next dialog action",
                group: "Dialog",
                cmd: () => moveAction(1),
              },
              {
                key: "shift+tab",
                desc: "Previous dialog action",
                group: "Dialog",
                cmd: () => moveAction(-1),
              },
            ]
          : []),
        ...(props.bindings ?? []).filter((binding) => {
          if (typeof binding.cmd !== "string") return true
          return visible.some((item) => item.command === binding.cmd)
        }),
      ],
    }
  })

  let scroll: ScrollBoxRenderable | undefined
  const ref: DialogSelectRef<T> = {
    get filter() {
      return store.filter
    },
    get filtered() {
      return filtered()
    },
    moveTo(value) {
      const index = flat().findIndex((option) => isDeepEqual(option.value, value))
      if (index >= 0) moveTo(index, true)
    },
  }
  props.ref?.(ref)

  const left = createMemo(() => visibleActions().filter((item) => item.side !== "right"))
  const right = createMemo(() => visibleActions().filter((item) => item.side === "right"))

  // The footer is padded by 6 columns, with 2 between its actions and at least as many between its two sides.
  const stacked = createMemo(() => {
    if (!props.stackActions) return false
    const actions = visibleActions()
    const needed = actions.reduce((sum, item) => sum + stringWidth(`${item.title} ${item.label}`) + 2, 6 - 2)
    return needed > dialogWidth(dialog.size, dimensions().width)
  })

  // The one path for an action's key, its footer click, and Enter on a focused action.
  function triggerAction(item: Action) {
    if (props.locked || isActionDisabled(item)) return
    setStore("input", "keyboard")
    const option = selected()
    if (item.scope === "dialog") return item.onTrigger(option)
    if (option) item.onTrigger(option)
  }

  function isActionItem(item: VisibleAction): item is Action & { label: string } {
    return "onTrigger" in item
  }

  function isActionDisabled(item: Action) {
    return typeof item.disabled === "function" ? item.disabled(selected()) : item.disabled
  }

  function isActionFocused(item: VisibleAction) {
    if (props.locked) return false
    if (!isActionItem(item)) return false
    return actionItems().indexOf(item) === focusedAction()
  }

  function FooterAction(action: { item: VisibleAction }) {
    if (!isActionItem(action.item))
      return (
        <text>
          <span style={{ fg: theme.text }}>
            <b>{action.item.title}</b>{" "}
          </span>
          <span style={{ fg: theme.textMuted }}>{action.item.label}</span>
        </text>
      )
    const item = action.item
    const active = createMemo(() => isActionFocused(item))
    const disabled = createMemo(() => isActionDisabled(item))
    const fg = selectedForeground(theme)
    return (
      <box
        flexDirection="row"
        backgroundColor={active() ? theme.primary : RGBA.fromInts(0, 0, 0, 0)}
        onMouseUp={(event: MouseEvent) => isClick(event) && triggerAction(item)}
      >
        <text
          fg={disabled() ? theme.textMuted : active() ? fg : theme.text}
          attributes={active() ? TextAttributes.BOLD : undefined}
        >
          {item.title}
        </text>
        <text fg={disabled() ? theme.textMuted : active() ? fg : theme.textMuted}> {item.label}</text>
      </box>
    )
  }

  return (
    <box gap={1} paddingBottom={1} flexGrow={1}>
      <box paddingLeft={4} paddingRight={4}>
        <box flexDirection="row" justifyContent="space-between">
          {props.titleView ?? (
            <text fg={theme.text} attributes={TextAttributes.BOLD}>
              {props.title}
            </text>
          )}
          <text fg={theme.textMuted} onMouseUp={(event: MouseEvent) => isClick(event) && dialog.back()}>
            esc
          </text>
        </box>
        <Show when={props.renderFilter !== false}>
          <box paddingTop={1}>
            <input
              onInput={(e) => {
                if (props.locked) return
                batch(() => {
                  setStore("filter", e)
                  props.onFilter?.(e)
                })
              }}
              focusedBackgroundColor={theme.backgroundPanel}
              cursorColor={theme.primary}
              cursorStyle={tuiConfig.cursor}
              focusedTextColor={theme.textMuted}
              ref={(r) => {
                input = r
                input.traits = { status: "FILTER" }
                if (props.initialFilter) {
                  input.value = props.initialFilter
                  input.gotoBufferEnd()
                }
                setTimeout(() => {
                  if (!input) return
                  if (input.isDestroyed) return
                  input.focus()
                }, 1)
              }}
              placeholder={props.placeholder ?? "Search"}
              placeholderColor={theme.textMuted}
            />
          </box>
        </Show>
      </box>
      <box flexGrow={1} flexShrink={1}>
        <Show
          when={grouped().length > 0}
          fallback={
            props.emptyView ?? (
              <box paddingLeft={4} paddingRight={4} paddingTop={1}>
                <text fg={theme.textMuted}>No results found</text>
              </box>
            )
          }
        >
          <scrollbox
            paddingLeft={1}
            paddingRight={1}
            scrollbarOptions={{ visible: false }}
            scrollAcceleration={scrollAcceleration()}
            ref={(r: ScrollBoxRenderable) => (scroll = r)}
            maxHeight={height()}
          >
            <For each={groups()}>
              {({ category, options }, index) => (
                <>
                  <Show when={category}>
                    <box paddingTop={index() > 0 ? 1 : 0} paddingLeft={3}>
                      <Show
                        when={options()[0]?.categoryView}
                        fallback={
                          <text fg={theme.accent} attributes={TextAttributes.BOLD}>
                            {category}
                          </text>
                        }
                      >
                        {options()[0]?.categoryView}
                      </Show>
                    </box>
                  </Show>
                  <For each={options()}>
                    {(option) => {
                      const active = createMemo(() => !props.locked && isDeepEqual(option.value, selected()?.value))
                      const current = createMemo(() => isDeepEqual(option.value, props.current))
                      return (
                        <box
                          flexDirection="column"
                          position="relative"
                          onMouseMove={() => {
                            if (props.locked) return
                            setStore("input", "mouse")
                            setFocusedAction(undefined)
                          }}
                          onMouseUp={(event: MouseEvent) => {
                            if (props.locked) return
                            // A release that ends a drag copies what it selected; only a click chooses the row.
                            if (!isClick(event)) return
                            // A time in the row says what it was instead of choosing the row; the app's own
                            // time click stands down while a dialog is open.
                            const time = timeUnder(event, true)
                            if (time) {
                              void DialogAlert.show(dialog, "Time", describe(time, Date.now(), tuiConfig.datetime_format))
                              return
                            }
                            option.onSelect?.(dialog)
                            props.onSelect?.(option)
                          }}
                          onMouseOver={() => {
                            if (props.locked) return
                            if (store.input !== "mouse") return
                            const index = flat().findIndex((x) => isDeepEqual(x.value, option.value))
                            if (index === -1) return
                            moveTo(index)
                          }}
                          onMouseDown={() => {
                            if (props.locked) return
                            const index = flat().findIndex((x) => isDeepEqual(x.value, option.value))
                            if (index === -1) return
                            moveTo(index)
                          }}
                        >
                          <box
                            flexDirection="row"
                            paddingLeft={current() || option.gutter ? 1 : 3}
                            paddingRight={3}
                            gap={1}
                            backgroundColor={
                              active()
                                ? actionFocused()
                                  ? theme.backgroundElement
                                  : (option.bg ?? theme.primary)
                                : RGBA.fromInts(0, 0, 0, 0)
                            }
                          >
                            <Show when={!current() && option.margin}>
                              <box position="absolute" left={1} flexShrink={0}>
                                {option.margin}
                              </box>
                            </Show>
                            <Option
                              title={option.title}
                              titleView={option.titleView}
                              footer={flatten() ? (option.category ?? option.footer) : option.footer}
                              titleWidth={option.titleWidth}
                              truncateTitle={option.truncateTitle}
                              localizeTitle={option.localizeTitle}
                              description={option.description !== category ? option.description : undefined}
                              dimDescription={option.dimDescription}
                              bg={option.bg}
                              active={active()}
                              current={current()}
                              muted={actionFocused()}
                              gutter={option.gutter}
                              draw={option.draw}
                              columns={columns()}
                            />
                          </box>
                          <For each={option.details}>
                            {(detail) => (
                              <box paddingLeft={3} paddingRight={3}>
                                <text fg={theme.textMuted} wrapMode="none">
                                  {Locale.truncateMiddle(detail, Math.max(1, Math.min(76, dimensions().width - 12)))}
                                </text>
                              </box>
                            )}
                          </For>
                        </box>
                      )
                    }}
                  </For>
                </>
              )}
            </For>
          </scrollbox>
        </Show>
      </box>
      <Show when={props.footer || visibleActions().length} fallback={<box flexShrink={0} />}>
        <box
          paddingRight={2}
          paddingLeft={4}
          flexDirection={stacked() ? "column" : "row"}
          justifyContent="space-between"
          flexShrink={0}
        >
          <box
            flexDirection={stacked() ? "column" : "row"}
            alignItems={stacked() ? "flex-start" : "stretch"}
            gap={stacked() ? 0 : 2}
          >
            {props.footer}
            <For each={left()}>{(item) => <FooterAction item={item} />}</For>
          </box>
          <box
            flexDirection={stacked() ? "column" : "row"}
            alignItems={stacked() ? "flex-start" : "stretch"}
            gap={stacked() ? 0 : 2}
          >
            <For each={right()}>{(item) => <FooterAction item={item} />}</For>
          </box>
        </box>
      </Show>
    </box>
  )
}

function Option(props: {
  title: string
  titleView?: JSX.Element
  description?: string
  dimDescription?: boolean
  /** The highlighted row's own background, when it is not the theme's. */
  bg?: RGBA
  active?: boolean
  current?: boolean
  muted?: boolean
  footer?: JSX.Element | string
  titleWidth?: number
  truncateTitle?: boolean | "left"
  localizeTitle?: boolean
  gutter?: () => JSX.Element
  draw?: (row: DialogSelectRow) => JSX.Element
  /** The columns the row's line has. */
  columns: number
  onMouseOver?: () => void
}) {
  const { theme } = useTheme()
  const tuiConfig = useTuiConfig()
  const fg = selectedForeground(theme)
  const truncated = (title: string) =>
    props.truncateTitle === false
      ? title
      : props.truncateTitle === "left"
        ? Locale.truncateLeft(title, props.titleWidth ?? 61)
        : Locale.truncate(title, props.titleWidth ?? 61)
  // The title with its times on the viewer's clock, truncated as any title is; a time the ellipsis cuts
  // into still shows what is left of it and copies whole.
  const shown = createMemo(() => {
    if (!props.localizeTitle) return
    const local = localizeText(props.title, undefined, tuiConfig.datetime_format)
    const text = truncated(local.text)
    if (text === local.text) return { text, spans: local.spans }
    const left = props.truncateTitle === "left"
    const from = left ? local.text.length - text.length + 1 : 0
    const to = left ? local.text.length : text.length - 1
    const shift = left ? 1 - from : 0
    const spans = local.spans
      .filter((span) => span.end > from && span.start < to)
      .map((span) => ({ ...span, start: Math.max(span.start, from) + shift, end: Math.min(span.end, to) + shift }))
    return { text, spans }
  })
  let target: TextRenderable | undefined
  createEffect(() => {
    const title = shown()
    if (!title || !target) return
    record(target, title.text + (props.description ? ` ${props.description}` : ""), title.spans)
  })
  const highlighted = () => props.active && !props.muted
  const descriptionColor = () => {
    if (!highlighted()) return theme.textMuted
    return props.dimDescription ? weakerText(fg, props.bg ?? theme.primary) : fg
  }
  const text = createMemo(() => {
    if (props.active && !props.muted) return fg
    if (props.muted && (props.active || props.current)) return theme.textMuted
    if (props.current) return theme.primary
    return theme.text
  })
  const Marker = () => (
    <>
      <Show when={props.current && !props.gutter}>
        <text flexShrink={0} fg={text()} marginRight={0}>
          ●
        </text>
      </Show>
      <Show when={props.gutter}>
        <box flexShrink={0} marginRight={0}>
          {props.gutter?.()}
        </box>
      </Show>
    </>
  )
  if (props.draw)
    return (
      <>
        <Marker />
        {props.draw({
          get columns() {
            return props.columns
          },
          get state() {
            if (!props.active) return "plain"
            return props.muted ? "dimmed" : "highlighted"
          },
          get color() {
            return text()
          },
          get weakColor() {
            return descriptionColor()
          },
        })}
      </>
    )

  return (
    <>
      <Marker />
      <text
        flexGrow={1}
        fg={text()}
        attributes={highlighted() && !props.dimDescription ? TextAttributes.BOLD : undefined}
        overflow="hidden"
        wrapMode="none"
        paddingLeft={3}
        ref={(renderable: TextRenderable) => (target = renderable)}
      >
        {props.titleView ??
          (shown() ? (
            <For each={segments(shown()!.text, shown()!.spans)}>
              {(segment) => (segment.time ? <u>{segment.text}</u> : <span>{segment.text}</span>)}
            </For>
          ) : (
            <Show when={highlighted() && props.dimDescription} fallback={truncated(props.title)}>
              <b>{truncated(props.title)}</b>
            </Show>
          ))}
        <Show when={props.description}>
          <span style={{ fg: descriptionColor() }}> {props.description}</span>
        </Show>
      </text>
      <Show when={props.footer}>
        <box flexShrink={0}>
          <text fg={props.active && !props.muted ? fg : theme.textMuted}>{props.footer}</text>
        </box>
      </Show>
    </>
  )
}

// The pieces of `text` to draw, each shown time marked.
function segments(text: string, spans: readonly ShownTime[]) {
  const out: { text: string; time?: boolean }[] = []
  let at = 0
  for (const span of spans) {
    if (span.start > at) out.push({ text: text.slice(at, span.start) })
    out.push({ text: text.slice(span.start, span.end), time: true })
    at = span.end
  }
  if (at < text.length) out.push({ text: text.slice(at) })
  return out
}
