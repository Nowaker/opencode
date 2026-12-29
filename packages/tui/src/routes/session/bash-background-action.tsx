import { createMemo, createResource, createSignal, Show } from "solid-js"
import { MouseButton, type MouseEvent } from "@opentui/core"
import type { ToolPart } from "@opencode-ai/sdk/v2"
import { useProject } from "../../context/project"
import { useSDK } from "../../context/sdk"
import { useTheme } from "../../context/theme"
import { useBindings } from "../../keymap"
import { onClick } from "../../ui/click"

export type BashBackgroundTarget = {
  readonly directory: string
  readonly sessionID: string
  readonly messageID: string
  readonly callID: string
  readonly jobID: string
}

export type BashBackgroundOwner = {
  readonly available: (target: BashBackgroundTarget) => Promise<boolean>
  readonly move: (target: BashBackgroundTarget) => Promise<string | undefined>
}

/**
 * What the button that moves a running Bash command to the background says and does. The call keeps this while it runs
 * rather than the button, which changes place once there is output.
 */
export function useBashBackground(props: { readonly part: ToolPart; readonly sessionID: string }) {
  const sdk = useSDK()
  const project = useProject()
  const [moving, setMoving] = createSignal(false)
  const [error, setError] = createSignal<string>()

  const jobID = createMemo(() => {
    if (props.part.sessionID !== props.sessionID || props.part.state.status !== "running") return
    const marker: unknown = props.part.state.metadata?.foregroundJobID
    if (typeof marker === "string") return marker
  })
  const target = createMemo(() => {
    const id = jobID()
    const directory = project.instance.directory()
    if (!sdk.bashBackground || !id || !directory) return
    return {
      directory,
      sessionID: props.part.sessionID,
      messageID: props.part.messageID,
      callID: props.part.callID,
      jobID: id,
    }
  })
  const [verified] = createResource(target, async (candidate) => {
    return (await sdk.bashBackground?.available(candidate).catch(() => false)) ? candidate : undefined
  })
  const show = () => target() && verified() === target()
  const enabled = () => Boolean(show() && !moving() && !error())
  const move = async () => {
    const candidate = target()
    if (!candidate || !enabled()) return
    setMoving(true)
    try {
      const id = await sdk.bashBackground?.move(candidate)
      if (id) return
      setError("Could not move this Bash command to the background.")
    } catch {
      setError("Could not confirm the move to background.")
    }
    setMoving(false)
  }

  useBindings(() => ({
    commands: enabled()
      ? [
          {
            namespace: "palette",
            name: `bash.background.${props.part.id}`,
            title: "Send to background",
            desc: String(props.part.state.input?.command ?? "Bash"),
            category: "Session",
            run: () => {
              void move()
            },
          },
        ]
      : [],
  }))

  const label = createMemo(() => {
    if (!show() || error()) return
    return moving() ? "Sending to background..." : "Send to background"
  })
  return {
    /** The button's text; undefined while there is no button. */
    label,
    enabled,
    error: () => (show() ? error() : undefined),
    move: () => void move(),
  }
}

export type BashBackground = ReturnType<typeof useBashBackground>

/** The columns the button takes. */
export function bashBackgroundWidth(background: BashBackground) {
  const label = background.label()
  return label === undefined ? 0 : label.length + 2
}

export function BashBackgroundButton(props: { readonly background: BashBackground }) {
  return (
    <Show when={props.background.label()}>
      {(label) => <CommandButton label={label()} enabled={props.background.enabled()} onPress={props.background.move} />}
    </Show>
  )
}

function CommandButton(props: { readonly label: string; readonly enabled: boolean; readonly onPress: () => void }) {
  const { theme } = useTheme()
  const [hover, setHover] = createSignal(false)
  const click = onClick((event: MouseEvent) => {
    event.stopPropagation()
    if (props.enabled) props.onPress()
  })
  return (
    <box
      flexShrink={0}
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={hover() && props.enabled ? theme.backgroundMenu : theme.backgroundElement}
      onMouseOver={() => setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseDown={(event) => {
        event.stopPropagation()
        click.onMouseDown(event)
        // Else OpenTUI begins a selection here, and a drag from the button copies what it passes.
        if (event.button === MouseButton.LEFT) event.preventDefault()
      }}
      onMouseUp={(event) => {
        event.stopPropagation()
        click.onMouseUp(event)
      }}
    >
      <text selectable={false} fg={props.enabled ? theme.text : theme.textMuted}>
        {props.label}
      </text>
    </box>
  )
}

/** The button on a row of its own, for a command that has no output yet. */
export function BashBackgroundAction(props: { readonly background: BashBackground }) {
  const { theme } = useTheme()
  return (
    <Show when={props.background.label() || props.background.error()}>
      <box flexDirection="column" alignItems="flex-end" paddingRight={1}>
        <Show when={props.background.error()} fallback={<BashBackgroundButton background={props.background} />}>
          {(error) => <text fg={theme.warning}>{error()}</text>}
        </Show>
      </box>
    </Show>
  )
}

const SENT = "Sent to the background"

export type BackgroundCommand = {
  readonly id: string
  /** The session the call stands in; in a fork not the one the command belongs to. */
  readonly sessionID: string
  readonly ended: string | undefined
}

/** The command a finished Bash call left running: the call was over as soon as its command went to the background. */
export function backgroundCommand(part: ToolPart): BackgroundCommand | undefined {
  if (part.state.status !== "completed" || part.state.metadata.background !== true) return
  const { jobId, exit } = part.state.metadata
  if (typeof jobId !== "string") return
  // It ended while the call still waited for it to get ready.
  return { id: jobId, sessionID: part.sessionID, ended: typeof exit === "number" ? `exited with code ${exit}` : undefined }
}

/** The line as an expanded copy takes it. */
export function backgroundCommandText(command: BackgroundCommand) {
  return [SENT, command.id, command.ended].filter(Boolean).join("  ")
}

/**
 * Says that the command went on without its call, under which ID, and how it ended. Until the session is told of an
 * end it only says what is certain, that the command was sent there: an engine that is gone took its commands along.
 */
export function BackgroundCommandLine(props: BackgroundCommand) {
  const { theme } = useTheme()
  const sdk = useSDK()
  const [stop, setStop] = createSignal<"stopping" | "stopped" | "gone" | "elsewhere" | "failed">()
  // Not with `toolResultForSessionID`, which would mark this as the agent's own stop: the agent gets the exit notice and
  // so learns that a person stopped its command.
  const run = () => {
    setStop("stopping")
    void sdk.client.experimental.background
      .cancel({ jobID: props.id, requestedBySessionID: props.sessionID })
      .then((result) => {
        // A sealed owner answers 409 as well, with another body.
        if (result.error && "_tag" in result.error && result.error._tag === "ConflictError") return setStop("elsewhere")
        setStop(result.error ? "failed" : result.data ? "stopped" : "gone")
      })
      .catch(() => setStop("failed"))
  }
  const ended = () => {
    const answer = stop()
    if (props.ended !== undefined) return props.ended
    if (answer === "stopped") return "stopped"
    if (answer === "gone") return "not running any more"
    if (answer === "elsewhere") return "belongs to another session"
  }
  return (
    <box flexDirection="row" flexWrap="wrap" columnGap={2} flexShrink={0}>
      <text fg={theme.textMuted}>{SENT}</text>
      <text fg={theme.text}>{props.id}</text>
      <Show
        when={ended()}
        fallback={
          <>
            <CommandButton label={stop() === "stopping" ? "Stopping..." : "Stop"} enabled={stop() !== "stopping"} onPress={run} />
            <Show when={stop() === "failed"}>
              <text fg={theme.warning}>Could not stop it</text>
            </Show>
          </>
        }
      >
        {(text) => <text fg={theme.textMuted}>{text()}</text>}
      </Show>
    </box>
  )
}
