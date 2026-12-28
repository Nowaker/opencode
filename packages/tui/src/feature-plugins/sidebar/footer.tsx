import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { BuiltinTuiPlugin } from "../builtins"
import { createMemo, createSignal, For, onMount, Show } from "solid-js"
import { displayPath } from "../../runtime"
import { useTuiPaths } from "../../context/runtime"
import { useTuiConfig } from "../../config"
import { TuiLayout } from "../../layout"
import { copyText, onClick } from "../../ui/click"
import { branchClick } from "../../ui/branch-click"
import type { MouseEvent } from "@opentui/core"
import { useClipboard } from "../../context/clipboard"
import { findPlugin, pluginVersion } from "../../util/plugin-version"

const id = "internal:sidebar-footer"

// A plugin's code stays as it was loaded when opencode started, so each version is read once.
const versions = new Map<string, ReturnType<typeof pluginVersion>>()

function PluginVersion(props: { api: TuiPluginApi; name: string; spec: string }) {
  const [version, setVersion] = createSignal<string>()
  onMount(() => {
    const read = versions.get(props.spec) ?? pluginVersion(props.spec)
    versions.set(props.spec, read)
    void read.then(setVersion)
  })
  return (
    <Show when={version()}>
      <text fg={props.api.theme.current.textMuted}>
        <span style={{ fg: props.api.theme.current.success }}>•</span> <b>{props.name}</b> {version()}
      </text>
    </Show>
  )
}

function View(props: { api: TuiPluginApi; sessionID: string }) {
  const paths = useTuiPaths()
  const tuiConfig = useTuiConfig()
  const clipboard = useClipboard()
  const theme = () => props.api.theme.current
  const plugins = createMemo(() => {
    const specs = (props.api.state.config.plugin ?? []).map((item) => (typeof item === "string" ? item : item[0]))
    return (tuiConfig.sidebar?.plugin_versions ?? []).flatMap((name) => {
      const spec = findPlugin(specs, name)
      return spec ? [{ name, spec }] : []
    })
  })
  const has = createMemo(() =>
    props.api.state.provider.some(
      (item) => item.id !== "opencode" || Object.values(item.models).some((model) => model.cost?.input !== 0),
    ),
  )
  const done = createMemo(() => props.api.kv.get("dismissed_getting_started", false))
  const show = createMemo(() => !has() && !done())
  const path = createMemo(() => {
    const session = props.api.state.session.get(props.sessionID)
    const dir = session?.directory || props.api.state.path.directory || paths.cwd
    const shown = displayPath(dir, paths.home, tuiConfig.path_display?.roots)
    const branch = session?.directory === props.api.state.path.directory ? props.api.state.vcs?.branch : undefined
    const name = shown.lastIndexOf("/") + 1
    return {
      directory: dir,
      shown,
      branch,
      parent: shown.slice(0, name),
      name: shown.slice(name) + (branch ? ":" + branch : ""),
    }
  })

  return (
    <box gap={TuiLayout.Sidebar.footerGap}>
      <Show when={show()}>
        <box
          backgroundColor={theme().backgroundElement}
          paddingTop={1}
          paddingBottom={1}
          paddingLeft={2}
          paddingRight={2}
          flexDirection="row"
          gap={1}
        >
          <text flexShrink={0} fg={theme().text}>
            ⬖
          </text>
          <box flexGrow={1} gap={1}>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={theme().text}>
                <b>Getting started</b>
              </text>
              <text fg={theme().textMuted} onMouseDown={() => props.api.kv.set("dismissed_getting_started", true)}>
                ✕
              </text>
            </box>
            <text fg={theme().textMuted}>OpenCode includes free models so you can start immediately.</text>
            <text fg={theme().textMuted}>
              Connect from 75+ providers to use other models, including Claude, GPT, Gemini etc
            </text>
            <box
              flexDirection="row"
              gap={1}
              justifyContent="space-between"
              {...onClick(() => props.api.keymap.dispatchCommand("provider.connect"))}
            >
              <text fg={theme().text}>Connect provider</text>
              <text fg={theme().textMuted}>/connect</text>
            </box>
          </box>
        </box>
      </Show>
      <text
        {...onClick((event: MouseEvent) => {
          if (branchClick(props.api, tuiConfig, event, { directory: path().shown, branch: path().branch })) return
          copyText(clipboard, props.api.ui.toast, path().directory)
        })}
      >
        <span style={{ fg: theme().textMuted }}>{path().parent}</span>
        <span style={{ fg: theme().text }}>{path().name}</span>
      </text>
      <box>
        <text fg={theme().textMuted}>
          <span style={{ fg: theme().success }}>•</span> <b>Open</b>
          <span style={{ fg: theme().text }}>
            <b>Code</b>
          </span>{" "}
          <span>{props.api.app.version}</span>
        </text>
        <For each={plugins()}>{(plugin) => <PluginVersion api={props.api} {...plugin} />}</For>
      </box>
    </box>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 100,
    slots: {
      sidebar_footer(_ctx, props) {
        return <View api={api} sessionID={props.session_id} />
      },
    },
  })
}

const plugin: BuiltinTuiPlugin = {
  id,
  tui,
}

export default plugin
