import { InputRenderable, RenderableEvents, type RGBA } from "@opentui/core"
import { createEffect, createMemo, createSignal, on, onCleanup, Show, untrack } from "solid-js"
import { useTuiConfig } from "../../config"
import { useLocal } from "../../context/local"
import { useSDK } from "../../context/sdk"
import { useSync } from "../../context/sync"
import { selectedForeground, useTheme } from "../../context/theme"
import { useBindings } from "../../keymap"
import { TuiLayout } from "../../layout"
import { onClick } from "../../ui/click"
import { useDialog } from "../../ui/dialog"
import { useToast } from "../../ui/toast"
import { errorTitle } from "../../util/error"
import { label } from "../../util/model"
import { Spinner } from "../spinner"
import { DialogSessionTitleModel } from "../dialog-session-title-model"

export type TitleModel = { providerID: string; modelID: string }
/** What belongs to the draft of a new session: its title, and the model picked to write it. */
export type SessionTitleDraft = { title?: string; titleModel?: TitleModel }

// Left on the home screen when another screen opens, for the next home prompt.
let kept: SessionTitleDraft | undefined

/**
 * The optional title of the session the home prompt will start (tui.json home.session_title). The engine says which
 * model would write it, and writes one from the prompt's text on request.
 */
export function createSessionTitle(input: {
  /** The home prompt with the field switched on. */
  enabled: () => boolean
  /** The prompt's text, pasted blocks included. */
  text: () => string
  /** Where the session will run; undefined while that is not decided. */
  directory: () => string | undefined
  /** Input is refused, as before a restart: nothing may change what was read for it. */
  closed: () => boolean
}) {
  const sdk = useSDK()
  const sync = useSync()
  const local = useLocal()
  const toast = useToast()
  // A session's prompt has no such field: it leaves what is kept to the next home prompt.
  const before = input.enabled() ? kept : undefined
  if (before) kept = undefined
  const [title, setTitle] = createSignal(before?.title ?? "")
  const [chosen, setChosen] = createSignal<TitleModel | undefined>(before?.titleModel)
  // Undefined until the engine answered, null when it writes no titles.
  const [answered, setAnswered] = createSignal<TitleModel | null>()
  const configured = () => answered() ?? undefined
  const [failure, setFailure] = createSignal<string>()
  const [working, setWorking] = createSignal<AbortController>()
  onCleanup(() => {
    working()?.abort()
    if (title() || chosen()) kept = draft()
  })

  function draft(): SessionTitleDraft {
    const text = title().replace(/\s+/g, " ").trim()
    const model = chosen()
    return { ...(text && { title: text }), ...(model && { titleModel: model }) }
  }

  // The prompt's model, the directory and the config decide it; a config that changed arrives with the next sync.
  const question = createMemo(
    () => {
      if (!input.enabled() || !sync.ready || !local.model.ready) return
      const model = local.model.current()
      const { small_model, agent } = sync.data.config
      return {
        directory: input.directory(),
        ...(model && { providerID: model.providerID, modelID: model.modelID }),
        config: [small_model, agent?.title],
      }
    },
    undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  )
  createEffect(
    on(question, (asked) => {
      if (!asked) return
      const abort = new AbortController()
      onCleanup(() => abort.abort())
      const { config: _, ...query } = asked
      void sdk.client.sessionTitle.model(query, { signal: abort.signal }).then(
        (result) => {
          if (abort.signal.aborted) return
          // An engine from before the route answers with something else: the field then only takes a title.
          setAnswered(result.data?.model?.modelID ? result.data.model : null)
        },
        () => {
          if (!abort.signal.aborted) setAnswered(null)
        },
      )
    }),
  )

  const empty = () => !input.text().trim()

  function cancel() {
    working()?.abort()
    setWorking(undefined)
  }

  function generate() {
    if (!configured() || working() || empty()) return
    const model = local.model.current()
    const before = title()
    const abort = new AbortController()
    setFailure(undefined)
    setWorking(abort)
    void sdk.client.sessionTitle
      .generate(
        {
          directory: input.directory(),
          text: input.text(),
          model: model && { providerID: model.providerID, modelID: model.modelID },
          titleModel: chosen(),
        },
        { signal: abort.signal },
      )
      .then(
        (result) => (result.data?.title ? { title: result.data.title } : { error: result.error }),
        (error: unknown) => ({ error }),
      )
      .then((result) => {
        if (abort.signal.aborted) return
        setWorking(undefined)
        if (input.closed()) return
        if ("error" in result) return fail(errorTitle(result.error))
        // Typed meanwhile, so it is the person's own.
        if (title() !== before)
          return toast.show({ message: "Kept the title you typed", variant: "info", duration: 3000 })
        setTitle(result.title)
      })
  }

  // The empty field says it until the next key; over a title only a toast can.
  function fail(reason: string) {
    if (!title()) return setFailure(reason)
    toast.show({ title: "No title generated", message: reason, variant: "error" })
  }

  return {
    title,
    chosen,
    configured,
    answered,
    failure,
    working,
    empty,
    generate,
    cancel,
    draft,
    type(text: string) {
      if (text === title()) return
      setFailure(undefined)
      setTitle(text)
    },
    choose: setChosen,
    /** Puts a draft's title in the field, and with a title, even an empty one, the model picked for it or none. */
    restore(next: SessionTitleDraft) {
      if (next.title !== undefined) setTitle(next.title)
      if (next.title !== undefined || next.titleModel !== undefined) setChosen(next.titleModel)
    },
    /** The title went with its session, or its prompt was cleared by whoever set it. */
    clear() {
      cancel()
      setFailure(undefined)
      setTitle("")
      setChosen(undefined)
    },
  }
}

export type SessionTitle = ReturnType<typeof createSessionTitle>

type Stop = "model" | "generate"

/** The field's row above the prompt: the title, the model that writes it when it is left empty, and "Generate now". */
export function SessionTitleField(props: {
  state: SessionTitle
  visible: boolean
  disabled: boolean
  /** The keyboard belongs to a dialog. */
  suspended: boolean
  onFocus: () => void
  onLeave: () => void
  ref: (field: InputRenderable | undefined) => void
}) {
  const T = TuiLayout.SessionTitle
  const { theme } = useTheme()
  const sync = useSync()
  const tuiConfig = useTuiConfig()
  const dialog = useDialog()
  const [field, setField] = createSignal<InputRenderable>()
  const [width, setWidth] = createSignal(0)
  const [stop, setStop] = createSignal<Stop>()
  onCleanup(() => props.ref(undefined))

  const model = () => {
    const value = props.state.chosen() ?? props.state.configured()
    return value ? label(sync.data.provider, value.providerID, value.modelID, tuiConfig.model_label) : ""
  }
  const end = createMemo(() =>
    props.state.configured()
      ? TuiLayout.sessionTitleEnd({ width: width(), model: Bun.stringWidth(model()) })
      : { button: false, model: 0 },
  )
  const stops = () => [...(end().model ? (["model"] as const) : []), ...(end().button ? (["generate"] as const) : [])]

  function pickModel() {
    setStop(undefined)
    dialog.replace(() => <DialogSessionTitleModel state={props.state} />)
  }
  function press() {
    if (props.state.working()) return props.state.cancel()
    props.state.generate()
  }
  function step(direction: 1 | -1) {
    const list = [undefined, ...stops()]
    setStop(list[(list.indexOf(stop()) + direction + list.length) % list.length])
  }
  function enter() {
    if (stop() === "model") return pickModel()
    if (stop() === "generate") return press()
    props.onLeave()
  }
  function leave() {
    setStop(undefined)
    props.onLeave()
  }

  createEffect(() => {
    const input = field()
    const text = props.state.title()
    if (!input || input.isDestroyed || input.value === text) return
    input.value = text
  })

  // Scoped to the focused field, so these run before the same keys of the prompt and the app.
  useBindings(() => ({
    target: field,
    enabled: () => !props.disabled && !props.suspended,
    bindings: [
      { key: "return", desc: "Go to the prompt", group: "Session title", cmd: enter },
      { key: "down", desc: "Go to the prompt", group: "Session title", cmd: leave },
      { key: "tab", desc: "Next: model, generate", group: "Session title", cmd: () => step(1) },
      { key: "shift+tab", desc: "Previous: generate, model", group: "Session title", cmd: () => step(-1) },
      {
        key: "escape",
        desc: "Cancel, or go to the prompt",
        group: "Session title",
        cmd: () => (props.state.working() ? props.state.cancel() : leave()),
      },
      // With an empty field the key does what it does in an empty prompt.
      ...(props.state.title()
        ? tuiConfig.keybinds.get("prompt.clear").map((binding) => ({ ...binding, cmd: () => props.state.type("") }))
        : []),
    ],
  }))

  const marked = (which: Stop, color: RGBA) =>
    stop() === which
      ? { fg: selectedForeground(theme, theme.primary), bg: theme.primary }
      : { fg: color, bg: theme.backgroundElement }

  return (
    <box
      visible={props.visible}
      height={1}
      width="100%"
      flexShrink={0}
      marginBottom={T.gapBelow}
      border={["left"]}
      borderColor={theme.border}
      onSizeChange={function () {
        setWidth(this.width)
      }}
    >
      <box
        height={1}
        width="100%"
        backgroundColor={theme.backgroundElement}
        paddingLeft={TuiLayout.Prompt.paddingX}
        paddingRight={TuiLayout.Prompt.paddingX}
        flexDirection="row"
        gap={T.gap}
      >
        <input
          flexGrow={1}
          flexShrink={1}
          minWidth={1}
          placeholder={props.state.failure() ? `No title: ${props.state.failure()}` : T.placeholder}
          placeholderColor={props.state.failure() ? theme.error : theme.textMuted}
          backgroundColor={theme.backgroundElement}
          focusedBackgroundColor={theme.backgroundElement}
          textColor={theme.text}
          focusedTextColor={theme.text}
          cursorColor={theme.text}
          cursorStyle={tuiConfig.cursor}
          onInput={(text) => {
            setStop(undefined)
            props.state.type(text)
          }}
          onMouseDown={(event) => {
            if (props.disabled) return event.preventDefault()
            setStop(undefined)
          }}
          onKeyDown={(event: { preventDefault(): void }) => {
            if (props.disabled) event.preventDefault()
          }}
          ref={(input: InputRenderable) => {
            input.value = untrack(props.state.title)
            input.gotoBufferEnd()
            input.traits = { status: "TITLE" }
            input.on(RenderableEvents.FOCUSED, () => props.onFocus())
            input.on(RenderableEvents.BLURRED, () => setStop(undefined))
            setField(input)
            props.ref(input)
          }}
        />
        <Show when={end().model}>
          <text
            flexShrink={0}
            wrapMode="none"
            {...marked("model", props.state.chosen() ? theme.text : theme.textMuted)}
            {...onClick(() => !props.disabled && pickModel())}
          >
            {TuiLayout.sessionTitleModel(model(), end().model)}
          </text>
        </Show>
        <Show when={end().button}>
          <box flexShrink={0} width={T.generate.length} {...onClick(() => !props.disabled && press())}>
            <Show
              when={props.state.working()}
              fallback={
                <text wrapMode="none" {...marked("generate", props.state.empty() ? theme.textMuted : theme.text)}>
                  {T.generate}
                </text>
              }
            >
              <Spinner color={stop() === "generate" ? theme.primary : theme.text}>{T.cancel}</Spinner>
            </Show>
          </box>
        </Show>
      </box>
    </box>
  )
}
