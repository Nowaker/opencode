import { MouseButton, TextAttributes, type MouseEvent } from "@opentui/core"
import { createMemo, createSignal, Index, Match, Show, Switch } from "solid-js"
import { SPINNER_FRAMES, Spinner } from "../../component/spinner"
import { useTuiConfig } from "../../config"
import { useKV } from "../../context/kv"
import { useSDK } from "../../context/sdk"
import { useTheme } from "../../context/theme"
import { onClick } from "../../ui/click"
import { useDialog } from "../../ui/dialog"
import { DialogSelect } from "../../ui/dialog-select"
import { useToast } from "../../ui/toast"
import { Locale } from "../../util/locale"
import { secondTicker } from "../../util/ticker"
import { backgroundRows, COLUMN_GAP, isEnded, sortBackground, toggleText, wakeLabel, wakeMark, type BackgroundRow } from "./background-rows"

export const BACKGROUND_MAX_ROWS = 4

/** The lines the section takes for this many items. */
export function backgroundHeight(items: number, maxRows = BACKGROUND_MAX_ROWS) {
  return Math.min(items, maxRows) + (items > maxRows ? 1 : 0)
}

function useSwitchWake(sessionID: () => string) {
  const sdk = useSDK()
  const toast = useToast()
  return (id: string) => {
    const wake = sdk.background.items().find((item) => item.id === id)?.wake
    if (!wake) return toast.show({ message: "Nothing tells this session how it ends.", variant: "info" })
    void sdk.background.setWake(sessionID(), id, wake === "turn" ? "queue" : "turn").then(
      ({ late }) => {
        if (!late) return
        const now = sdk.background.items().find((item) => item.id === id)
        toast.show({
          message:
            now?.wakeFixed && !isEnded(now)
              ? `This can't be switched: its result ${now.wake === "queue" ? "is queued" : "starts a turn"}.`
              : "Too late: its result was already handed over.",
          variant: "info",
        })
      },
      (error: unknown) =>
        toast.show({ message: error instanceof Error ? error.message : String(error), variant: "error" }),
    )
  }
}

/** One line per thing running in the background of the session in view, between the chat and the prompt. */
export function BackgroundSection(props: { sessionID: string; width: number; busy: boolean }) {
  const sdk = useSDK()
  const config = useTuiConfig()
  const { theme } = useTheme()
  const switchWake = useSwitchWake(() => props.sessionID)
  const items = sdk.background.items
  // Ended items keep their time, so only a running one needs the clock.
  const now = createMemo(() => (items().some((item) => !isEnded(item)) ? secondTicker.watch() : Date.now()))
  const view = createMemo(() =>
    backgroundRows({
      items: items(),
      width: props.width,
      maxRows: config.background_activity?.max_rows ?? BACKGROUND_MAX_ROWS,
      now: now(),
      datetime: config.datetime_format,
    }),
  )

  return (
    <Show when={view().rows.length > 0}>
      <box flexShrink={0} flexDirection="column">
        <Index each={view().rows}>
          {(row) => <Row row={row()} busy={props.busy} now={now()} onToggle={() => switchWake(row().id)} />}
        </Index>
        <Show when={view().more > 0}>
          <text fg={theme.textMuted} wrapMode="none">
            {`  +${view().more} more`}
          </text>
        </Show>
      </box>
    </Show>
  )
}

function Row(props: { row: BackgroundRow; busy: boolean; now: number; onToggle: () => void }) {
  const { theme } = useTheme()
  const [hover, setHover] = createSignal(false)
  const click = onClick((event: MouseEvent) => {
    event.stopPropagation()
    props.onToggle()
  })
  const gap = " ".repeat(COLUMN_GAP)

  return (
    <box height={1} flexShrink={0} flexDirection="row">
      <box width={1} flexShrink={0}>
        <Glyph status={props.row.glyph} busy={props.busy} now={props.now} />
      </box>
      <text fg={theme.textMuted} flexShrink={0} wrapMode="none">
        <Show when={props.row.tool}>
          <span style={{ fg: theme.text }}>{` ${props.row.tool}`}</span>
        </Show>
        {props.row.title ? ` ${props.row.title}` : ""}
        {`${props.row.tool ? gap : " "}${props.row.elapsed}`}
        {props.row.since ? `${gap}${props.row.since}` : ""}
      </text>
      <box
        marginLeft={COLUMN_GAP}
        flexShrink={0}
        backgroundColor={hover() && !props.row.toggle.fixed ? theme.backgroundMenu : undefined}
        onMouseOver={() => setHover(true)}
        onMouseOut={() => setHover(false)}
        onMouseDown={(event) => {
          click.onMouseDown(event)
          // Keep the prompt focused.
          if (event.button === MouseButton.LEFT) event.preventDefault()
        }}
        onMouseUp={click.onMouseUp}
      >
        <text
          fg={props.row.toggle.mark === "●" && !props.row.toggle.fixed ? theme.text : theme.textMuted}
          attributes={props.row.toggle.fixed ? TextAttributes.DIM : undefined}
          wrapMode="none"
        >
          {toggleText(props.row.toggle.mark, props.row.toggle.label)}
        </text>
      </box>
    </box>
  )
}

// While a turn runs the chat's own spinners redraw the screen, so this one moves with them. In an idle session it
// takes one step with each second of the timer, which redraws the row anyway.
function Glyph(props: { status: BackgroundRow["glyph"]; busy: boolean; now: number }) {
  const { theme } = useTheme()
  const kv = useKV()
  return (
    <Switch>
      <Match when={props.status === "running" && (props.busy || !kv.get("animations_enabled", true))}>
        <Spinner color={theme.text} />
      </Match>
      <Match when={props.status === "running"}>
        <text fg={theme.text}>{SPINNER_FRAMES[Math.floor(props.now / 1000) % SPINNER_FRAMES.length]}</text>
      </Match>
      <Match when={props.status === "paused"}>
        <text fg={theme.warning}>⏸</text>
      </Match>
      <Match when={props.status === "completed"}>
        <text fg={theme.success}>✓</text>
      </Match>
      <Match when={true}>
        <text fg={theme.error}>✗</text>
      </Match>
    </Switch>
  )
}

/** Every background item of the session, also the ones the section has no room for; Enter switches the selected one. */
export function DialogBackground(props: { sessionID: string }) {
  const sdk = useSDK()
  const config = useTuiConfig()
  const switchWake = useSwitchWake(() => props.sessionID)
  return (
    <DialogSelect
      title="Background activity"
      placeholder="Search"
      preserveSelection
      options={sortBackground(sdk.background.items()).map((item) => ({
        title: item.title.replace(/\s+/g, " ").trim(),
        value: item.id,
        description: [item.tool, item.note, `since ${Locale.todayTimeOrDateFirst(item.startedAt, config.datetime_format)}`]
          .filter(Boolean)
          .join(" · "),
        footer: `${wakeMark(item)} ${wakeLabel(item)}`,
      }))}
      onSelect={(option) => switchWake(option.value)}
      emptyView={<EmptyBackground />}
    />
  )
}

function EmptyBackground() {
  const { theme } = useTheme()
  const dialog = useDialog()
  return (
    <box paddingLeft={4} {...onClick(() => dialog.clear())}>
      <text fg={theme.textMuted}>Nothing runs in the background of this session.</text>
    </box>
  )
}
