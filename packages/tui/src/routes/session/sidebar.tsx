import { useProject } from "../../context/project"
import { useSync } from "../../context/sync"
import { createEffect, createMemo, createSignal, Show } from "solid-js"
import { TextAttributes, type MouseEvent } from "@opentui/core"
import { useTheme } from "../../context/theme"
import { TuiConfig, useTuiConfig } from "../../config"
import { useKV } from "../../context/kv"
import { InstallationChannel, InstallationVersion } from "@opencode-ai/core/installation/version"
import { usePluginRuntime } from "../../plugin/runtime"

import { getScrollAcceleration } from "../../util/scroll"
import { WorkspaceLabel } from "../../component/workspace-label"
import { TuiLayout } from "../../layout"
import { useOpencodeKeymap } from "../../keymap"
import { onClick } from "../../ui/click"
import { markOwnIds } from "../../ui/id-click"
import { timeUnder } from "../../ui/in-text-time"
import { LocalizedText } from "../../ui/localized-text"

type KV = Pick<ReturnType<typeof useKV>, "get" | "set">
type Config = Pick<TuiConfig.Info, "sidebar">

// sidebar.pin_title set in tui.json decides on every start and /pin-title then lasts until opencode
// exits, across sessions; unset, /pin-title is remembered in kv.json.
const [titlePinToggled, setTitlePinToggled] = createSignal<boolean>()

export function sidebarTitlePinned(config: Config, kv: KV) {
  return titlePinToggled() ?? config.sidebar?.pin_title ?? kv.get("sidebar_pin_title", false)
}

// Returns the message to show when the toggle lasts only until exit.
export function toggleSidebarTitlePin(config: Config, kv: KV) {
  const next = !sidebarTitlePinned(config, kv)
  const configured = config.sidebar?.pin_title
  if (configured === undefined) return kv.set("sidebar_pin_title", next)
  setTitlePinToggled(next === configured ? undefined : next)
  if (next !== configured)
    return `Sidebar title ${next ? "pinned" : "unpinned"} until opencode exits: tui.json sets sidebar.pin_title`
}

// sidebar.session_id set in tui.json decides likewise; /session-id then lasts until opencode exits.
const [sessionIDToggled, setSessionIDToggled] = createSignal<boolean>()

export function sidebarShowsSessionID(config: Config, kv: KV) {
  return (
    sessionIDToggled() ??
    TuiLayout.sidebarShowsSessionId({
      kv: kv.get("sidebar_session_id"),
      configured: config.sidebar?.session_id,
      channel: InstallationChannel,
    })
  )
}

// Returns the message to show when the toggle lasts only until exit.
export function toggleSidebarSessionID(config: Config, kv: KV) {
  const next = !sidebarShowsSessionID(config, kv)
  const configured = config.sidebar?.session_id
  if (configured === undefined) return kv.set("sidebar_session_id", next)
  setSessionIDToggled(next === configured ? undefined : next)
  if (next !== configured)
    return `Session ID ${next ? "shown" : "hidden"} until opencode exits: tui.json sets sidebar.session_id`
}

// `floating` is the rows the sidebar may take while it lies over the transcript's top right corner; without it the
// sidebar is a column of the screen. `onRows` hears the rows everything in it needs, whichever it is.
export function Sidebar(props: { sessionID: string; floating?: number; onRows?: (rows: number) => void }) {
  const pluginRuntime = usePluginRuntime()
  const project = useProject()
  const sync = useSync()
  const { theme } = useTheme()
  const tuiConfig = useTuiConfig()
  const kv = useKV()
  const keymap = useOpencodeKeymap()
  const session = createMemo(() => sync.session.get(props.sessionID))
  const workspace = () => {
    const workspaceID = session()?.workspaceID
    if (!workspaceID) return
    return project.workspace.get(workspaceID)
  }
  const scrollAcceleration = createMemo(() => getScrollAcceleration(tuiConfig))
  const pinned = () => sidebarTitlePinned(tuiConfig, kv)
  const showSessionID = () => sidebarShowsSessionID(tuiConfig, kv)
  const [titleRows, setTitleRows] = createSignal(0)
  // Undefined until it is measured: an empty sidebar measures zero rows.
  const [contentRows, setContentRows] = createSignal<number>()
  const [footerRows, setFooterRows] = createSignal(0)
  const rows = createMemo(
    () => 2 * TuiLayout.Sidebar.paddingY + (pinned() ? titleRows() : 0) + (contentRows() ?? 0) + footerRows(),
  )
  createEffect(() => {
    if (contentRows() !== undefined) props.onRows?.(rows())
  })
  const title = () => (
    <pluginRuntime.Slot
      name="sidebar_title"
      mode="single_winner"
      session_id={props.sessionID}
      title={session()!.title}
      share_url={session()!.share?.url}
    >
      <box paddingRight={TuiLayout.Sidebar.titlePaddingRight}>
        {/* A title records no write time, so only a dated time in it is converted. A click on a time says
            what it was instead of renaming. */}
        <LocalizedText
          fg={theme.text}
          attributes={TextAttributes.BOLD}
          text={session()!.title}
          format={tuiConfig.datetime_format}
          {...onClick((event: MouseEvent) => {
            if (timeUnder(event, true)) return
            keymap.dispatchCommand("session.rename")
          })}
        />
        <Show when={showSessionID()}>
          <text ref={markOwnIds} fg={theme.textMuted}>
            {props.sessionID}
          </text>
        </Show>
        <Show when={session()!.workspaceID}>
          <text fg={theme.textMuted}>
            <Show
              when={workspace()}
              fallback={<WorkspaceLabel type="unknown" name={session()!.workspaceID!} status="error" icon />}
            >
              {(item) => (
                <WorkspaceLabel
                  type={item().type}
                  name={item().name}
                  status={project.workspace.status(item().id) ?? "error"}
                  icon
                />
              )}
            </Show>
          </text>
        </Show>
      </box>
    </pluginRuntime.Slot>
  )

  return (
    <Show when={session()}>
      <box
        backgroundColor={theme.backgroundPanel}
        width={TuiLayout.Sidebar.width}
        height={props.floating === undefined ? "100%" : Math.min(rows(), props.floating)}
        paddingTop={TuiLayout.Sidebar.paddingY}
        paddingBottom={TuiLayout.Sidebar.paddingY}
        paddingLeft={TuiLayout.Sidebar.paddingX}
        paddingRight={TuiLayout.Sidebar.paddingX}
        position={props.floating === undefined ? "relative" : "absolute"}
        top={0}
        right={0}
      >
        <Show when={pinned()}>
          <box
            flexShrink={0}
            paddingRight={1}
            paddingBottom={1}
            onSizeChange={function () {
              setTitleRows(this.height)
            }}
          >
            {title()}
          </box>
        </Show>
        <scrollbox
          flexGrow={1}
          scrollAcceleration={scrollAcceleration()}
          verticalScrollbarOptions={{
            trackOptions: {
              backgroundColor: theme.background,
              foregroundColor: theme.borderActive,
            },
          }}
        >
          <box
            flexShrink={0}
            gap={TuiLayout.Sidebar.gap}
            onSizeChange={function () {
              setContentRows(this.height)
            }}
          >
            <Show when={!pinned()}>
              <box paddingRight={TuiLayout.Sidebar.contentPaddingRight}>{title()}</box>
            </Show>
            <pluginRuntime.Slot name="sidebar_content" session_id={props.sessionID} />
          </box>
        </scrollbox>

        <box
          flexShrink={0}
          gap={TuiLayout.Sidebar.gap}
          paddingTop={TuiLayout.Sidebar.footerPaddingTop}
          onSizeChange={function () {
            setFooterRows(this.height)
          }}
        >
          <pluginRuntime.Slot name="sidebar_footer" mode="single_winner" session_id={props.sessionID}>
            <text fg={theme.textMuted}>
              <span style={{ fg: theme.success }}>•</span> <b>Open</b>
              <span style={{ fg: theme.text }}>
                <b>Code</b>
              </span>{" "}
              <span>{InstallationVersion}</span>
            </text>
          </pluginRuntime.Slot>
        </box>
      </box>
    </Show>
  )
}
