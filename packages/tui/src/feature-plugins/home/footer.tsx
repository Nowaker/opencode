import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { BuiltinTuiPlugin } from "../builtins"
import { createMemo, Match, Show, Switch } from "solid-js"
import { displayPath } from "../../runtime"
import { useTuiPaths } from "../../context/runtime"
import { useTuiConfig } from "../../config"
import { useHomeSessionDestination } from "../../routes/home/session-destination"
import { TuiLayout } from "../../layout"
import { copyText, onClick } from "../../ui/click"
import { branchClick } from "../../ui/branch-click"
import type { MouseEvent } from "@opentui/core"
import { useClipboard } from "../../context/clipboard"
import { useDirectoryClick } from "../../ui/directory-click"

const id = "internal:home-footer"

function Directory(props: { api: TuiPluginApi }) {
  const theme = () => props.api.theme.current
  const destination = useHomeSessionDestination()
  const paths = useTuiPaths()
  const tuiConfig = useTuiConfig()
  const clipboard = useClipboard()
  const clicks = useDirectoryClick()
  const directory = createMemo(() => {
    const selected = destination?.destination()
    if (!selected || selected.type === "new") return
    return selected.directory
  })
  const dir = createMemo(() => {
    const value = directory()
    if (!value) return
    return {
      directory: displayPath(value, paths.home, tuiConfig.path_display?.roots),
      branch: value === (props.api.state.path.directory || paths.cwd) ? props.api.state.vcs?.branch : undefined,
    }
  })

  return (
    <Show when={dir()}>
      {(value) => (
        <text
          fg={theme().textMuted}
          {...onClick((event: MouseEvent) => {
            if (branchClick(props.api, tuiConfig, event, value())) return
            const path = directory()!
            // A plugin may do something else with it, such as start the session in another project.
            if (clicks?.run({ directory: path, location: "home_footer" })) return
            copyText(clipboard, props.api.ui.toast, path)
          })}
        >
          {value().directory + (value().branch ? ":" + value().branch : "")}
        </text>
      )}
    </Show>
  )
}

function Mcp(props: { api: TuiPluginApi }) {
  const theme = () => props.api.theme.current
  const list = createMemo(() => props.api.state.mcp())
  const has = createMemo(() => list().length > 0)
  const err = createMemo(() => list().some((item) => item.status === "failed"))
  const count = createMemo(() => list().filter((item) => item.status === "connected").length)

  return (
    <Show when={has()}>
      <box
        gap={1}
        flexDirection="row"
        flexShrink={0}
        {...onClick(() => props.api.keymap.dispatchCommand("opencode.status"))}
      >
        <text fg={theme().text}>
          <Switch>
            <Match when={err()}>
              <span style={{ fg: theme().error }}>⊙ </span>
            </Match>
            <Match when={true}>
              <span style={{ fg: count() > 0 ? theme().success : theme().textMuted }}>⊙ </span>
            </Match>
          </Switch>
          {count()} MCP
        </text>
        <text fg={theme().textMuted}>/status</text>
      </box>
    </Show>
  )
}

function Version(props: { api: TuiPluginApi }) {
  const theme = () => props.api.theme.current

  return (
    <box flexShrink={0}>
      <text fg={theme().textMuted}>{props.api.app.version}</text>
    </box>
  )
}

function View(props: { api: TuiPluginApi }) {
  return (
    <box
      width="100%"
      paddingTop={TuiLayout.Home.footerPaddingY}
      paddingBottom={TuiLayout.Home.footerPaddingY}
      paddingLeft={TuiLayout.Home.footerPaddingX}
      paddingRight={TuiLayout.Home.footerPaddingX}
      flexDirection="row"
      flexShrink={0}
      gap={TuiLayout.Home.footerGap}
    >
      <Directory api={props.api} />
      <Mcp api={props.api} />
      <box flexGrow={1} />
      <Version api={props.api} />
    </box>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 100,
    slots: {
      home_footer() {
        return <View api={api} />
      },
    },
  })
}

const plugin: BuiltinTuiPlugin = {
  id,
  tui,
}

export default plugin
