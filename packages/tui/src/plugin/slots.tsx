import type { TuiPluginApi, TuiSlotContext, TuiSlotMap, TuiSlotProps } from "@opencode-ai/plugin/tui"
import { CliRenderEvents, MouseButton, type MouseEvent, type PluginContext, type Renderable } from "@opentui/core"
import { createSlot, createSolidSlotRegistry, type JSX, type SolidPlugin } from "@opentui/solid"
import { children, createEffect, createRoot, createSignal, onCleanup } from "solid-js"
import type { TuiConfig } from "../config"
import { TuiLayout } from "../layout"
import { isRecord } from "../util/record"

type RuntimeSlotMap = TuiSlotMap<Record<string, object>>
type SlotView = <Name extends string>(props: TuiSlotProps<Name>) => JSX.Element | null

export type HostSlotPlugin<Slots extends Record<string, object> = {}> = SolidPlugin<TuiSlotMap<Slots>, TuiSlotContext>
export type HostPluginApi = TuiPluginApi
export type HostSlots = {
  register: {
    (plugin: HostSlotPlugin): () => void
    <Slots extends Record<string, object>>(plugin: HostSlotPlugin<Slots>): () => void
  }
  dispose: () => void
}

function isHostSlotPlugin(value: unknown): value is HostSlotPlugin<Record<string, object>> {
  if (!isRecord(value)) return false
  if (typeof value.id !== "string") return false
  return isRecord(value.slots)
}

const BUILTIN_SIDEBAR_PREFIX = "internal:sidebar-"

// Built-in sections are addressed by their short name ("mcp"), plugin sections by
// the id their slot registration received ("my-plugin", "my-plugin:1").
export function sidebarSectionName(id: string) {
  return id.startsWith(BUILTIN_SIDEBAR_PREFIX) ? id.slice(BUILTIN_SIDEBAR_PREFIX.length) : id
}

// Listed sections sort before every unlisted one, which keep their default order;
// that way a section added later is never lost.
export function sidebarSectionOrder(
  name: string,
  id: string,
  order: readonly string[] | undefined,
  fallback: number | undefined,
) {
  const index = order?.findIndex((entry) => entry === name || entry === id) ?? -1
  return index === -1 ? fallback : Number.MIN_SAFE_INTEGER + index
}

type SidebarRenderer<Slots extends Record<string, object>, Context extends PluginContext> = NonNullable<
  SolidPlugin<Slots, Context>["slots"]["sidebar_content"]
>

/*
 * Applies `sidebar.order` / `sidebar.hidden` to one slot registration. Order belongs to
 * a whole registration, so its `sidebar_content` moves into a registration of its own
 * and its other slots keep their place.
 */
export function placeSidebarSection<
  Slots extends Record<string, object> & { sidebar_content: object },
  Context extends PluginContext,
>(
  plugin: SolidPlugin<Slots, Context>,
  sidebar: TuiConfig.Sidebar | undefined,
  wrap?: (name: string, content: SidebarRenderer<Slots, Context>) => SidebarRenderer<Slots, Context>,
): SolidPlugin<Slots, Context>[] {
  const content = plugin.slots.sidebar_content
  if (!content || (!wrap && !sidebar?.order?.length && !sidebar?.hidden?.length)) return [plugin]
  const name = sidebarSectionName(plugin.id)
  const host = { ...plugin, slots: { ...plugin.slots, sidebar_content: undefined } }
  if (sidebar?.hidden?.some((entry) => entry === name || entry === plugin.id)) return [host]
  return [
    host,
    {
      id: `${plugin.id}:sidebar`,
      order: sidebarSectionOrder(name, plugin.id, sidebar?.order, plugin.order),
      slots: { sidebar_content: wrap ? wrap(name, content) : content },
    },
  ]
}

export const SIDEBAR_ORDER_KEY = "sidebar_order"

// `sidebar.order` set in tui.json decides on every start and a dragged order then lasts until
// opencode exits; unset, the dragged order is remembered in kv.json.
const [draggedOrder, setDraggedOrder] = createSignal<string[]>()

type OrderKV = Pick<TuiPluginApi["kv"], "get" | "set">

export function sidebarOrderChanged(kv: OrderKV) {
  return draggedOrder() !== undefined || kv.get(SIDEBAR_ORDER_KEY) !== undefined
}

export function resetSidebarOrder(kv: OrderKV) {
  setDraggedOrder(undefined)
  kv.set(SIDEBAR_ORDER_KEY, undefined)
}

export function moveSidebarSection(names: readonly string[], from: string, to: string) {
  const next = names.filter((name) => name !== from)
  next.splice(names.indexOf(to), 0, from)
  return next
}

export function createSlots() {
  const empty: SlotView = () => null
  const [view, setView] = createSignal<SlotView>(empty)
  const Slot: SlotView = (props) => view()(props)
  // OpenTUI keeps one registry per renderer, with the context it was made with. Restart after a crash brings a new API.
  const [current, setCurrent] = createSignal<HostPluginApi>()
  const context: TuiSlotContext = {
    get theme() {
      return current()!.theme
    },
  }

  return {
    Slot,
    setup(api: HostPluginApi, sidebar?: TuiConfig.Sidebar): HostSlots {
      setCurrent(() => api)
      const registry = createSolidSlotRegistry<RuntimeSlotMap, TuiSlotContext>(
        api.renderer,
        context,
        {
          onPluginError(event) {
            console.error("[tui.slot] plugin error", {
              plugin: event.pluginId,
              slot: event.slot,
              phase: event.phase,
              source: event.source,
              message: event.error.message,
            })
          },
        },
      )
      const slot = createSlot<RuntimeSlotMap, TuiSlotContext>(registry)
      setView(() => (props: TuiSlotProps<string>) => slot(props))

      const sections = new Map<string, { name: string; pluginID: string; fallback?: number }>()
      const savedOrder = () => {
        const dragged = draggedOrder() ?? sidebar?.order
        if (dragged) return dragged
        const saved: unknown = api.kv.get(SIDEBAR_ORDER_KEY)
        if (!Array.isArray(saved)) return undefined
        return saved.filter((item): item is string => typeof item === "string")
      }
      const rank = (section: { name: string; pluginID: string; fallback?: number }, order = savedOrder()) =>
        sidebarSectionOrder(section.name, section.pluginID, order, section.fallback) ?? 0
      const disposeOrder = createRoot((dispose) => {
        createEffect(() => {
          const order = savedOrder()
          sections.forEach((section, id) => registry.updateOrder(id, rank(section, order)))
        })
        return dispose
      })

      const [dragging, setDragging] = createSignal<string>()
      const [over, setOver] = createSignal<string>()
      let pressed: { readonly name: string } | undefined
      const move = (from: string, to: string) => {
        const names = [...sections.values()].toSorted((a, b) => rank(a) - rank(b)).map((section) => section.name)
        const next = moveSidebarSection(names, from, to)
        if (!sidebar?.order) return api.kv.set(SIDEBAR_ORDER_KEY, next)
        const first = draggedOrder() === undefined
        setDraggedOrder(next)
        if (first)
          api.ui.toast({
            message: "Sidebar order kept until opencode exits: tui.json sets sidebar.order",
            variant: "info",
          })
      }

      // The release after a lost focus still reaches a section as a drop, wherever the pointer is by then.
      const cancel = () => {
        pressed = undefined
        setDragging(undefined)
        api.renderer.off(CliRenderEvents.BLUR, cancel)
      }

      // OpenTUI releases the captured origin before delivering the drop to its target.
      const release = () => {
        const gesture = pressed
        if (!gesture) return
        queueMicrotask(() => {
          if (pressed === gesture) cancel()
        })
      }

      // Takes a press on a section's grip, or a ctrl press anywhere on its heading, as the start of a move.
      const grab = (section: Renderable, name: string, event: MouseEvent) => {
        if (event.button !== MouseButton.LEFT) return false
        cancel()
        if (event.y !== section.y) return false
        if (!event.modifiers.ctrl && event.x !== section.x + section.width - 1) return false
        pressed = { name }
        api.renderer.once(CliRenderEvents.BLUR, cancel)
        event.preventDefault()
        api.renderer.clearSelection()
        api.renderer.setCapturedRenderable(section)
        return true
      }

      const wrap = (name: string, content: SidebarRenderer<RuntimeSlotMap, TuiSlotContext>) =>
        ((ctx, props) => {
          const resolved = children(() => content(ctx, props))
          // The sidebar can close, or show another session, while a section of it is held.
          onCleanup(() => {
            if (pressed?.name !== name) return
            cancel()
            api.renderer.setCapturedRenderable(undefined)
          })
          return (
            <box
              paddingRight={TuiLayout.Sidebar.contentPaddingRight}
              visible={resolved.toArray().some((item) => item !== null && item !== undefined && item !== false)}
              backgroundColor={
                dragging() !== undefined && dragging() !== name && over() === name
                  ? api.theme.current.backgroundElement
                  : undefined
              }
              // With text selected, a ctrl press goes only to what registered for it here, never to onMouseDown.
              ref={(section: Renderable) => (section.onSelectionPress = (event) => grab(section, name, event))}
              onMouseDown={function (event) {
                grab(this, name, event)
              }}
              onMouseDrag={(event) => {
                if (event.button === MouseButton.LEFT && !event.isDragging && pressed) setDragging(pressed.name)
              }}
              onMouseOver={() => setOver(name)}
              onMouseOut={() => setOver(undefined)}
              onMouseUp={release}
              onMouseDragEnd={release}
              onMouseDrop={(event) => {
                if (event.button !== MouseButton.LEFT) return
                const from = pressed?.name
                release()
                if (from && from !== name) move(from, name)
              }}
            >
              {resolved()}
              <text position="absolute" top={0} right={0} fg={api.theme.current.textMuted} selectable={false}>
                ⠿
              </text>
            </box>
          )
        }) satisfies SidebarRenderer<RuntimeSlotMap, TuiSlotContext>

      return {
        register(plugin: HostSlotPlugin) {
          if (!isHostSlotPlugin(plugin)) return () => {}
          const items = placeSidebarSection(plugin, { order: savedOrder(), hidden: sidebar?.hidden }, wrap)
          const disposers = items.map((item) => {
            const dispose = registry.register(item)
            if (!item.slots.sidebar_content) return dispose
            sections.set(item.id, { name: sidebarSectionName(plugin.id), pluginID: plugin.id, fallback: plugin.order })
            return () => {
              sections.delete(item.id)
              dispose()
            }
          })
          return () => disposers.forEach((dispose) => dispose())
        },
        dispose() {
          disposeOrder()
          setView(() => empty)
        },
      }
    },
    clear() {
      setView(() => empty)
    },
  }
}
