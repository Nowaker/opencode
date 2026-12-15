import { createMemo, createResource, createSignal, Show } from "solid-js"
import type { MouseEvent, RGBA } from "@opentui/core"
import type { Part, ToolPart } from "@opencode-ai/sdk/v2"
import { useProject } from "../../context/project"
import { useSDK } from "../../context/sdk"
import { selectedForeground, useTheme } from "../../context/theme"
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

export type BackgroundJob = { readonly id: string; readonly outputPath?: string }

export type BackgroundExit = {
  readonly messageID: string
  readonly status: string
  readonly exitCode?: string
  readonly summary?: string
}

// The shell tool returns as soon as a call moves to the background, so the part is "completed" while the job runs on.
export function backgroundJob(metadata: Record<string, unknown> | undefined): BackgroundJob | undefined {
  if (metadata?.background !== true || typeof metadata.jobId !== "string") return
  return { id: metadata.jobId, outputPath: typeof metadata.outputPath === "string" ? metadata.outputPath : undefined }
}

export function backgroundExit(
  messages: readonly { id: string; role: string }[],
  partsOf: (messageID: string) => readonly Part[],
  jobID: string,
): BackgroundExit | undefined {
  const tag = (text: string, name: string) => text.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1]?.trim()
  for (const message of messages) {
    if (message.role !== "user") continue
    const text = partsOf(message.id).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
    if (!text.includes("call: vibeterm_bash_exit") || tag(text, "task-id") !== jobID) continue
    return {
      messageID: message.id,
      status: tag(text, "status") ?? "ended",
      exitCode: tag(text, "exit-code"),
      summary: tag(text, "summary"),
    }
  }
}

export function BackgroundJobRow(props: {
  readonly job: BackgroundJob
  readonly sessionID: string
  readonly since?: string
  readonly exit?: BackgroundExit
  readonly onReveal: (messageID: string) => void
}) {
  const { theme } = useTheme()
  const sdk = useSDK()
  const [stop, setStop] = createSignal<"stopping" | "stop requested" | "not running in this OpenCode" | "stop failed">()
  const stopClick = onClick((event: MouseEvent) => {
    event.stopPropagation()
    if (stop()) return
    setStop("stopping")
    void sdk.client.experimental.background
      .cancel({ jobID: props.job.id, toolResultForSessionID: props.sessionID })
      .then((result) => setStop(result.error ? "stop failed" : result.data ? "stop requested" : "not running in this OpenCode"))
      .catch(() => setStop("stop failed"))
  })
  const revealClick = onClick((event: MouseEvent) => {
    event.stopPropagation()
    const exit = props.exit
    if (exit) props.onReveal(exit.messageID)
  })
  const outcome = (exit: BackgroundExit) => {
    const ran = exit.summary?.match(/after (.+)$/)?.[1]
    return [exit.status, exit.exitCode !== undefined ? `exit ${exit.exitCode}` : undefined].filter(Boolean).join(", ") +
      (ran ? ` after ${ran}` : "")
  }
  const badge = (label: string, color: RGBA) => (
    <span style={{ bg: color, fg: selectedForeground(theme, color), bold: true }}> {label} </span>
  )
  return (
    <Show
      when={props.exit}
      fallback={
        <box>
          <box flexDirection="row">
            <text fg={theme.textMuted} flexShrink={1}>
              {badge("IN BACKGROUND", theme.warning)}
              <span style={{ fg: theme.text }}> {props.job.id}</span>
              <Show when={props.since}>{(since) => <span> since {since()}</span>}</Show>
              <span> · </span>
            </text>
            <text
              flexShrink={0}
              wrapMode="none"
              fg={stop() ? theme.textMuted : theme.primary}
              onMouseDown={stopClick.onMouseDown}
              onMouseUp={stopClick.onMouseUp}
            >
              {stop() ?? "stop"}
            </text>
          </box>
          <Show when={props.job.outputPath}>{(path) => <text fg={theme.textMuted}>output: {path()}</text>}</Show>
          <text fg={theme.textMuted}>agents stop it with background_cancel {props.job.id}</text>
        </box>
      }
    >
      {(exit) => (
        <text fg={theme.textMuted} onMouseDown={revealClick.onMouseDown} onMouseUp={revealClick.onMouseUp}>
          {badge("BACKGROUND DONE", exit().status === "completed" && (exit().exitCode ?? "0") === "0" ? theme.success : theme.error)}
          <span style={{ fg: theme.text }}> {props.job.id}</span>
          <span> · {outcome(exit())} · </span>
          <span style={{ fg: theme.primary }}>result {exit().messageID}</span>
        </text>
      )}
    </Show>
  )
}

export function BashBackgroundAction(props: { readonly part: ToolPart; readonly sessionID: string }) {
  const { theme } = useTheme()
  const sdk = useSDK()
  const project = useProject()
  const [hover, setHover] = createSignal(false)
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
  const click = onClick((event: MouseEvent) => {
    event.stopPropagation()
    void move()
  })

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

  return (
    <Show when={show()}>
      <box flexDirection="column" alignItems="flex-end" paddingRight={1}>
        <Show
          when={error()}
          fallback={
            <box
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={hover() && enabled() ? theme.backgroundMenu : theme.backgroundElement}
              onMouseOver={() => setHover(true)}
              onMouseOut={() => setHover(false)}
              onMouseDown={(event) => {
                event.stopPropagation()
                click.onMouseDown(event)
              }}
              onMouseUp={(event) => {
                event.stopPropagation()
                click.onMouseUp(event)
              }}
            >
              <text fg={moving() ? theme.textMuted : theme.text}>
                {moving() ? "Sending to background..." : "Send to background"}
              </text>
            </box>
          }
        >
          <text fg={theme.warning}>{error()}</text>
        </Show>
      </box>
    </Show>
  )
}
