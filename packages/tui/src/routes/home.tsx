import { Prompt, PromptSpace, type PromptRef } from "../component/prompt"
import { createEffect, createMemo, createSignal, onMount, Show, onCleanup, untrack } from "solid-js"
import { Logo } from "../component/logo"
import { logo } from "../logo"
import { useSync } from "../context/sync"
import { Toast } from "../ui/toast"
import { useArgs } from "../context/args"
import { useRoute, useRouteData } from "../context/route"
import { usePromptRef } from "../context/prompt"
import { useLocal } from "../context/local"
import { usePluginRuntime } from "../plugin/runtime"
import { useEditorContext } from "../context/editor"
import { useTerminalDimensions } from "@opentui/solid"
import { useTuiConfig } from "../config"
import { HomeSessionDestinationProvider } from "./home/session-destination"
import { useUpdateNotification } from "../context/update-notification"
import { useTheme } from "../context/theme"
import { useExit } from "../context/exit"
import { TuiLayout } from "../layout"
import { isClick } from "../ui/click"
import { useStartupPrompt } from "../context/startup-prompt"

export function Home() {
  const pluginRuntime = usePluginRuntime()
  const sync = useSync()
  const router = useRoute()
  const route = useRouteData("home")
  const promptRef = usePromptRef()
  const [ref, setRef] = createSignal<PromptRef | undefined>()
  const args = useArgs()
  const local = useLocal()
  const editor = useEditorContext()
  const dimensions = useTerminalDimensions()
  const tuiConfig = useTuiConfig()
  const update = useUpdateNotification()
  const [logoWidth, setLogoWidth] = createSignal(0)
  const [logoHeight, setLogoHeight] = createSignal(0)
  const [noticeHeight, setNoticeHeight] = createSignal(0)
  const [columnHeight, setColumnHeight] = createSignal<number>()
  const notice = () => (update.notification() ? noticeHeight() : 0)
  const promptMaxWidth = createMemo(() => TuiLayout.homePromptMaxWidth(tuiConfig.prompt?.max_width, dimensions().width))
  const showLogo = createMemo(() => {
    if (tuiConfig.home?.logo === false) return false
    const height = columnHeight()
    if (height === undefined) return true
    // The logo's measured height is kept while it is hidden, so it comes back once it fits.
    return TuiLayout.homeLogoFits({
      height,
      logo: logoHeight() || logo.left.length,
      notice: notice(),
      sessionTitle: tuiConfig.home?.session_title,
    })
  })
  const position = () => tuiConfig.home?.prompt_position ?? "middle"
  const [promptHeight, setPromptHeight] = createSignal(0)
  const [bottomHeight, setBottomHeight] = createSignal(0)
  const stack = createMemo(() =>
    TuiLayout.homeStack({
      height: columnHeight() ?? dimensions().height,
      logo: showLogo() ? logoHeight() : 0,
      prompt: notice() + promptHeight(),
      bottom: bottomHeight(),
      position: position(),
    }),
  )
  const promptSpace = createMemo(() => {
    const height = columnHeight()
    if (height === undefined) return
    return TuiLayout.homePromptSpace({
      height,
      logo: showLogo() ? logoHeight() : 0,
      notice: notice(),
    })
  })
  // The tips keep their own height in an absolute box, which is how the stack learns it. Above
  // the logo it hangs from the bottom, so a squeeze takes the padding above the tip first.
  const tips = () => (
    <box width="100%" height={stack().bottom} flexShrink={0} overflow="hidden">
      <box
        position="absolute"
        top={stack().tipsAbove ? undefined : 0}
        bottom={stack().tipsAbove ? 0 : undefined}
        left={0}
        width="100%"
        alignItems="center"
        onSizeChange={function () {
          // An empty box is still a row tall.
          setBottomHeight(this.getChildren().length ? this.height : 0)
        }}
      >
        <pluginRuntime.Slot name="home_bottom" />
      </box>
    </box>
  )
  const startup = useStartupPrompt()
  // `text` as the prompt holds it: it has line endings of its own.
  const [offered, setOffered] = createSignal<{ readonly prompt: PromptRef; readonly text: string }>()

  onMount(() => {
    editor.clearSelection()
  })

  const bind = (r: PromptRef | undefined) => {
    setRef(r)
    promptRef.set(r)
    if (startup.offered || !r) return
    if (route.prompt) {
      r.set(route.prompt)
      startup.offered = true
      startup.done = true
      return
    }
    if (!args.prompt) return
    // It was meant for the session this TUI opens. Offered here it would go into a new one, now or whenever somebody
    // opens the home screen.
    if (args.sessionID || args.continue) return
    offer(r, args.prompt)
  }

  function offer(prompt: PromptRef, text: string) {
    prompt.set({ input: text, parts: [] })
    startup.offered = true
    setOffered({ prompt, text: prompt.current.input })
  }

  // `--continue` with no session to continue ends here, and starts a new one. That is known once the sessions are loaded.
  createEffect(() => {
    const r = ref()
    if (!r || !args.prompt || !args.continue || args.sessionID || startup.offered || startup.done || startup.sessionID) return
    if (sync.status === "loading" || sync.data.session.some((session) => !session.parentID)) return
    const text = args.prompt
    untrack(() => (r.current.input || r.current.parts.length > 0 ? startup.giveBack() : offer(r, text)))
  })

  // Left before it went out, its text goes along into the next prompt, for the person to send.
  onCleanup(() => {
    if (startup.offered) startup.done = true
  })

  // One that could not go out where it was meant to is shown here, unless something else is in the box.
  createEffect(() => {
    const r = ref()
    if (!r || !args.prompt || !startup.returned()) return
    // Once the prompt has put back the text it kept from the screen before.
    const text = args.prompt
    queueMicrotask(() => {
      if (ref() !== r || r.current.input || r.current.parts.length > 0) return
      startup.takeBack()
      r.set({ input: text, parts: [] }, { holdEnter: "start" })
    })
  })

  // Sends --prompt once. The prompt turns a submit down without a word while it is locked, has no agent yet or is about
  // to move, so it is asked only when none of these holds, and each of them runs this again when it ends.
  createEffect(() => {
    const r = ref()
    const start = offered()
    if (startup.done || !r || r !== start?.prompt) return
    if (r.current.input !== start.text) {
      // Edited, or gone with something else that was sent: what is there now is the person's.
      startup.done = true
      return
    }
    if (!sync.ready || !local.model.ready || !local.agent.current()) return
    const handoff = r.handoff
    if (handoff && (handoff.disabled || !(handoff.ready || handoff.popup))) return
    startup.done = true
    r.submit({
      input: start.text,
      title: router.initial ? args.initialSessionTitle : undefined,
    })
  })

  return (
    <HomeSessionDestinationProvider>
      <box
        flexGrow={1}
        alignItems="center"
        paddingLeft={TuiLayout.Home.paddingX}
        paddingRight={TuiLayout.Home.paddingX}
        onSizeChange={function () {
          setColumnHeight(this.height)
        }}
      >
        <box height={0} flexGrow={position() === "top" ? 0 : 1} />
        <Show when={stack().tipsAbove}>{tips()}</Show>
        <Show when={showLogo()}>
          <box height={stack().gapAbove} flexShrink={0} />
          <box
            flexShrink={0}
            onSizeChange={function () {
              setLogoWidth(this.width)
              setLogoHeight(this.height)
            }}
          >
            <pluginRuntime.Slot name="home_logo" mode="replace">
              <Logo />
            </pluginRuntime.Slot>
          </box>
          <box height={stack().gapBelow} flexShrink={0} />
        </Show>
        <UpdateNotification width={showLogo() ? logoWidth() : undefined} onHeight={setNoticeHeight} />
        <box
          width="100%"
          maxWidth={promptMaxWidth()}
          zIndex={1000}
          paddingTop={TuiLayout.Home.promptPaddingTop}
          flexShrink={0}
          onSizeChange={function () {
            setPromptHeight(this.height)
          }}
        >
          <PromptSpace.Provider value={promptSpace}>
            <pluginRuntime.Slot name="home_prompt" mode="replace" ref={bind}>
              <Prompt
                ref={bind}
                right={<pluginRuntime.Slot name="home_prompt_right" />}
                placeholders={TuiLayout.HomePlaceholders}
              />
            </pluginRuntime.Slot>
          </PromptSpace.Provider>
        </box>
        <Show when={!stack().tipsAbove}>{tips()}</Show>
        <box height={0} flexGrow={position() === "bottom" ? 0 : 1} />
        <Toast />
      </box>
      <box width="100%" flexShrink={0}>
        <pluginRuntime.Slot name="home_footer" mode="single_winner" />
      </box>
    </HomeSessionDestinationProvider>
  )
}

function UpdateNotification(props: { width?: number; onHeight: (rows: number) => void }) {
  const update = useUpdateNotification()
  const exit = useExit()
  const { theme } = useTheme()
  const [hovered, setHovered] = createSignal(false)
  createEffect(() => {
    update.notification()
    setHovered(false)
  })

  return (
    <Show when={update.notification()} keyed>
      {(state) => (
        <box
          flexShrink={0}
          flexDirection="row"
          justifyContent="center"
          width={props.width}
          maxWidth="100%"
          onSizeChange={function () {
            props.onHeight(this.height)
          }}
          gap={1}
          backgroundColor={hovered() ? theme.backgroundElement : undefined}
          onMouseOver={() => setHovered(true)}
          onMouseOut={() => setHovered(false)}
          onMouseUp={(event) => {
            if (!isClick(event)) return
            if (state.type === "installed") return exit()
            update.open?.()
          }}
        >
          <text fg={theme.textMuted}>
            <span style={{ fg: theme.primary }}>{state.type === "installed" ? "/exit" : "/update"}</span>
            {state.type === "available"
              ? ` to install v${state.version}`
              : state.type === "major"
                ? " to upgrade to OpenCode 2.0"
                : state.target.type === "major"
                  ? " restart to use OpenCode 2.0"
                  : ` restart to use v${state.target.version}`}
          </text>
        </box>
      )}
    </Show>
  )
}
