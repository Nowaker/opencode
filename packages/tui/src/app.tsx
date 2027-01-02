import path from "path"
import { render, TimeToFirstDraw, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { registerOpencodeSpinner } from "./component/register-spinner"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { Deferred, Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import { Flag } from "@opencode-ai/core/flag/flag"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { ErrorRecord } from "@opencode-ai/core/observability/error-record"
import { StrayOutput } from "@opencode-ai/core/observability/stray-output"
import { ClipboardProvider, useClipboard, type ClipboardService } from "./context/clipboard"
import { ExitProvider, useExit } from "./context/exit"
import { EpilogueProvider } from "./context/epilogue"
import * as Selection from "./util/selection"
import { CliRenderEvents, MouseButton, type MouseEvent } from "@opentui/core"
import type { StartupProgress } from "./context/startup-progress"
import { RouteProvider, useRoute } from "./context/route"
import {
  Switch,
  Match,
  createEffect,
  createMemo,
  ErrorBoundary,
  createSignal,
  onMount,
  onCleanup,
  batch,
  Show,
  on,
  type Accessor,
} from "solid-js"
import { TuiPathsProvider, TuiStartupProvider, TuiTerminalEnvironmentProvider, useTuiStartup } from "./context/runtime"
import { DialogProvider, useDialog } from "./ui/dialog"
import { DialogAlert } from "./ui/dialog-alert"
import { DialogProvider as DialogProviderList } from "./component/dialog-provider"
import { ErrorComponent } from "./component/error-component"
import { PluginRouteMissing } from "./component/plugin-route-missing"
import { ProjectProvider, useProject } from "./context/project"
import { EditorContextProvider } from "./context/editor"
import { useEvent } from "./context/event"
import { SDKProvider, useSDK, type BindSessionOwner, type EventSource, type HumanSubmissionFetch } from "./context/sdk"
import type { BashBackgroundOwner } from "./routes/session/bash-background-action"
import type { ApprovedActivitySource } from "./routes/session/approved-action"
import type { NextTurnSource } from "./component/prompt/next-turn"
import { StartupLoading } from "./component/startup-loading"
import { mountInstantScreen } from "./component/instant-screen"
import { InstantPrompt } from "./instant"
import { createStartupPrompt, StartupPromptProvider, useStartupPrompt } from "./context/startup-prompt"
import { SyncProvider, useSync } from "./context/sync"
import { DataProvider } from "./context/data"
import { LocationProvider } from "./context/location"
import { LocalProvider, useLocal } from "./context/local"
import { PermissionProvider } from "./context/permission"
import { DialogModel } from "./component/dialog-model"
import { useConnected } from "./component/use-connected"
import { DialogMcp } from "./component/dialog-mcp"
import { DialogStatus } from "./component/dialog-status"
import { DialogDebug } from "./component/dialog-debug"
import { DialogThemeList } from "./component/dialog-theme-list"
import { DialogHelp } from "./ui/dialog-help"
import { DialogAgent } from "./component/dialog-agent"
import { DialogSessionList } from "./component/dialog-session-list"
import { DialogWorkspaceList } from "./component/dialog-workspace-list"
import { DialogConsoleOrg } from "./component/dialog-console-org"
import { ThemeProvider, useTheme } from "./context/theme"
import { Home } from "./routes/home"
import { Session } from "./routes/session"
import { createSessionChatVisibility } from "./routes/session/session-chat-visibility"
import { TranscriptFilter } from "./routes/session/transcript-filter"
import { PromptHistoryProvider } from "./component/prompt/history"
import { FrecencyProvider } from "./component/prompt/frecency"
import { PromptStashProvider } from "./component/prompt/stash"
import { PromptAdmissionProvider, usePromptAdmission } from "./prompt/admission"
import { createPromptSend } from "./prompt/deliver"
import { ToastProvider, useToast } from "./ui/toast"
import { isDefaultTitle } from "./util/session"
import { KVProvider, useKV } from "./context/kv"
import { UpdateNotificationProvider, useUpdateNotification, type UpdateSource } from "./context/update-notification"
import * as Model from "./util/model"
import { ArgsProvider, useArgs, type Args } from "./context/args"
import { openUrl } from "@opencode-ai/core/open"
import { PromptRefProvider, usePromptRef } from "./context/prompt"
import { ComposerSealProvider, createComposerSeal, useComposerSeal } from "./context/composer-seal"
import { TuiConfigProvider, useTuiConfig, type TuiConfig } from "./config"
import { createTuiApiAdapters } from "./plugin/adapters"
import { copyText, onClick } from "./ui/click"
import { copyMode, toggleCopyMode } from "./ui/collapsed-copy"
import { createClickHandlers, createIdClick, idUnder } from "./ui/id-click"
import { describe as describeTime, timeUnder } from "./ui/in-text-time"
import type { TuiTextClickEvent } from "@opencode-ai/plugin/tui"
import { createDirectoryClick, DirectoryClickContext } from "./ui/directory-click"
import { createTuiApi } from "./plugin/api"
import { createPluginRuntime, PluginRuntimeProvider, usePluginRuntime, type TuiPluginHost } from "./plugin/runtime"
import { describeTurnError } from "./plugin/turn-errors"
import { CommandPaletteDialog } from "./component/command-palette"
import {
  COMMAND_PALETTE_COMMAND,
  OPENCODE_BASE_MODE,
  OpencodeKeymapProvider,
  registerOpencodeKeymap,
  useBindings,
  useOpencodeKeymap,
} from "./keymap"

import { DialogVariant } from "./component/dialog-variant"
import { createTuiAttention } from "./attention"
import * as TuiAudio from "./audio"
import { win32DisableProcessedInput, win32FlushInputBuffer } from "./terminal-win32"
import { destroyRenderer } from "./util/renderer"
import { createTuiRenderer, tmuxWidthKeys } from "./util/tmux-emoji-width"
import { cliErrorMessage, errorFormat } from "./util/error"
import { startViewerTimeZoneReceiver } from "./util/viewer-time-zone-receiver"

registerOpencodeSpinner()

const appGlobalBindingCommands = [
  "session.list",
  "session.new",
  "session.quick_switch.1",
  "session.quick_switch.2",
  "session.quick_switch.3",
  "session.quick_switch.4",
  "session.quick_switch.5",
  "session.quick_switch.6",
  "session.quick_switch.7",
  "session.quick_switch.8",
  "session.quick_switch.9",
] as const

const appBindingCommands = [
  "command.palette.show",
  "model.list",
  "model.cycle_recent",
  "model.cycle_recent_reverse",
  "model.cycle_favorite",
  "model.cycle_favorite_reverse",
  "agent.list",
  "mcp.list",
  "agent.cycle",
  "agent.cycle.reverse",
  "variant.cycle",
  "variant.list",
  "provider.connect",
  "console.org.switch",
  "opencode.status",
  "opencode.debug",
  "theme.switch",
  "theme.switch_mode",
  "theme.mode.lock",
  "help.show",
  "docs.open",
  "diff.open",
  "workspace.list",
  "app.debug",
  "app.console",
  "app.heap_snapshot",
  "terminal.suspend",
  "terminal.title.toggle",
  "app.toggle.animations",
  "app.toggle.file_context",
  "app.toggle.diffwrap",
  "app.toggle.paste_summary",
  "app.toggle.session_directory_filter",
] as const

export type TuiInput = {
  url: string
  args: Args
  config: TuiConfig.Resolved
  onSnapshot?: () => Promise<string[]>
  directory?: string
  fetch?: typeof fetch
  headers?: RequestInit["headers"]
  events?: EventSource
  bashBackground?: BashBackgroundOwner
  bindSessionOwner?: BindSessionOwner
  /** Only for an engine in this process: a claim that a person submitted a prompt must not travel in a request. */
  humanSubmissionFetch?: HumanSubmissionFetch
  approvedAction?: ApprovedActivitySource
  /** Replaces the engine's own next-turn override source (`engineNextTurn`). */
  nextTurn?: NextTurnSource
  pluginHost: TuiPluginHost
  updater?: UpdateSource
  startupProgress?: StartupProgress
  // The clipboard copies go to; the system clipboard when omitted.
  clipboard?: ClipboardService
}

export const run = Effect.fn("Tui.run")(function* (input: TuiInput) {
  const global = yield* Global.Service
  const exit = { epilogue: undefined as string | undefined, reason: undefined as unknown }
  let promptsStored: Promise<void> | undefined
  const pluginHost = endedOncePerStart(input.pluginHost)
  const result = yield* Effect.scoped(
    Effect.gen(function* () {
      const rendererStarted = input.startupProgress?.start("Initialize terminal renderer")
      // Before the handover: until the renderer starts after it, nobody may be reading the keyboard.
      const widthKeys = yield* Effect.promise(() => tmuxWidthKeys())
      yield* Effect.promise(() => InstantPrompt.handover())
      const renderer = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            createTuiRenderer(widthKeys, {
              externalOutputMode: "passthrough",
              targetFps: 60,
              unfocusedFps: 1,
              gatherStats: false,
              exitOnCtrlC: false,
              useKittyKeyboard: {},
              autoFocus: false,
              selectionStartsAnywhere: true,
              openConsoleOnError: false,
              useMouse: !Flag.OPENCODE_DISABLE_MOUSE && input.config.mouse,
              consoleOptions: {
                keyBindings: [{ name: "y", ctrl: true, action: "copy-selection" }],
              },
            }),
          catch: (error) => (error instanceof Error ? error : new Error(String(error))),
        }),
        (renderer) =>
          Effect.sync(() => {
            destroyRenderer(renderer)
          }),
      )
      rendererStarted?.()
      win32DisableProcessedInput()
      // Until the renderer is gone, a warning, console line or stray write would land over the screen at the
      // cursor; it goes to output.jsonl in the log directory instead, and console lines still reach the overlay.
      // --print-logs asks for log lines on stderr, so it keeps the terminal as it was.
      if (process.env.OPENCODE_PRINT_LOGS !== "1")
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            StrayOutput.install({
              record: ErrorRecord.writer({
                file: path.join(global.log, "output.jsonl"),
                process: "tui",
                version: InstallationVersion,
                limit: StrayOutput.PER_MINUTE,
              }),
              keepConsole: true,
            }),
          ),
          (uninstall) => Effect.sync(uninstall),
        )
      const [instant, setInstant] = createSignal(InstantPrompt.screen())
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          if (!InstantPrompt.active()) return () => {}
          const paste = (event: { bytes: Uint8Array; preventDefault(): void }) => {
            if (InstantPrompt.paste(new TextDecoder().decode(event.bytes))) event.preventDefault()
          }
          const unmount = InstantPrompt.screen() ? mountInstantScreen(renderer, input.config.cursor) : undefined
          InstantPrompt.attach({
            render: () => renderer.requestRender(),
            exit: () => destroyRenderer(renderer),
            ended: () => {
              setInstant(false)
              // Ended from inside a render pass (the prompt's mount) or a key handler.
              queueMicrotask(() => unmount?.())
            },
          })
          renderer.prependInputHandler(InstantPrompt.feed)
          renderer.keyInput.on("paste", paste)
          return () => {
            renderer.removeInputHandler(InstantPrompt.feed)
            renderer.keyInput.off("paste", paste)
            InstantPrompt.claim()
          }
        }),
        (release) => Effect.sync(release),
      )
      const keymap = createDefaultOpenTuiKeymap(renderer)
      yield* Effect.acquireRelease(
        Effect.sync(() => registerOpencodeKeymap(keymap, renderer, input.config)),
        (unregister) => Effect.sync(unregister),
      )
      const onSighup = () => destroyRenderer(renderer)
      yield* Effect.acquireRelease(
        Effect.sync(() => process.on("SIGHUP", onSighup)),
        () => Effect.sync(() => process.off("SIGHUP", onSighup)),
      )
      // Finalizers run last to first. The plugins' starts before the tree is disposed, so that a plugin still finds the
      // prompt's text; disposing the tree is what sets the promise. A second SIGHUP must not cut this wait short.
      yield* Effect.addFinalizer(() => Effect.promise(async () => promptsStored))
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          try {
            await pluginHost.dispose()
          } catch (error) {
            console.error("Failed to dispose TUI plugins", error)
          }
        }),
      )
      yield* Effect.addFinalizer(() => Effect.sync(TuiAudio.dispose))
      const shutdown = yield* Deferred.make<unknown>()
      renderer.once("destroy", () => Deferred.doneUnsafe(shutdown, Effect.void))
      const pluginRuntime = createPluginRuntime()
      const startupPrompt = createStartupPrompt()

      yield* Effect.tryPromise(async () => {
        // Prewarm palette before ThemeProvider mounts so `system` theme avoids a first-paint fallback flash.
        void renderer.getPalette({ size: 16 }).catch(() => undefined)
        const mode = (await renderer.waitForThemeMode(1000)) ?? "dark"
        if (renderer.isDestroyed) return

        await render(() => {
          const stopViewerTimeZone = startViewerTimeZoneReceiver()
          if (stopViewerTimeZone) onCleanup(stopViewerTimeZone)
          const composerSeal = createComposerSeal(renderer)
          return (
            <ExitProvider
              exit={(reason) => {
                if (renderer.isDestroyed) return
                exit.reason = reason
                destroyRenderer(renderer)
              }}
            >
              <EpilogueProvider set={(value) => (exit.epilogue = value)}>
                <ErrorBoundary fallback={(error, reset) => <ErrorComponent error={error} reset={reset} mode={mode} />}>
                  <TuiPathsProvider
                    value={{
                      cwd: process.cwd(),
                      home: global.home,
                      state: global.state,
                      worktree: global.data + "/worktree",
                    }}
                  >
                    <TuiTerminalEnvironmentProvider
                      value={{
                        platform: process.platform,
                        multiplexer: process.env.TMUX ? "tmux" : process.env.STY ? "screen" : undefined,
                        displayServer: process.env.WAYLAND_DISPLAY
                          ? "wayland"
                          : process.env.DISPLAY
                            ? "x11"
                            : undefined,
                      }}
                    >
                      <TuiStartupProvider
                        value={{
                          initialRoute: process.env.OPENCODE_ROUTE ? JSON.parse(process.env.OPENCODE_ROUTE) : undefined,
                          skipInitialLoading: Boolean(process.env.OPENCODE_FAST_BOOT),
                          progress: input.startupProgress,
                        }}
                      >
                        <ClipboardProvider value={input.clipboard}>
                          <OpencodeKeymapProvider keymap={keymap}>
                            <ArgsProvider {...input.args}>
                              <StartupPromptProvider value={startupPrompt}>
                              <KVProvider>
                                <ToastProvider>
                                  <ComposerSealProvider value={composerSeal}>
                                    <RouteProvider
                                      initialRoute={
                                        input.args.continue
                                          ? {
                                              type: "session",
                                              sessionID: InstantPrompt.ContinuePlaceholder,
                                            }
                                          : undefined
                                      }
                                    >
                                      <TuiConfigProvider config={input.config}>
                                        <PluginRuntimeProvider value={pluginRuntime}>
                                          <SDKProvider
                                            bashBackground={input.bashBackground}
                                            bindSessionOwner={input.bindSessionOwner}
                                            humanSubmissionFetch={input.humanSubmissionFetch}
                                            approvedAction={input.approvedAction}
                                            nextTurn={input.nextTurn}
                                            url={input.url}
                                            directory={input.directory}
                                            fetch={input.fetch}
                                            headers={input.headers}
                                            events={input.events}
                                          >
                                            <PermissionProvider>
                                              <ProjectProvider>
                                                <SyncProvider>
                                                  <DataProvider>
                                                    <ThemeProvider mode={mode}>
                                                      <LocalProvider>
                                                        <PromptStashProvider>
                                                          <DialogProvider>
                                                            <FrecencyProvider>
                                                              <PromptHistoryProvider>
                                                                <PromptAdmissionProvider onLeave={(stored) => (promptsStored = stored)}>
                                                                  <PromptRefProvider>
                                                                    <EditorContextProvider>
                                                                      <LocationProvider>
                                                                        <UpdateNotificationProvider updater={input.updater}>
                                                                          <App
                                                                            instant={instant}
                                                                            onSnapshot={input.onSnapshot}
                                                                            pluginHost={pluginHost}
                                                                          />
                                                                        </UpdateNotificationProvider>
                                                                      </LocationProvider>
                                                                    </EditorContextProvider>
                                                                  </PromptRefProvider>
                                                                </PromptAdmissionProvider>
                                                              </PromptHistoryProvider>
                                                            </FrecencyProvider>
                                                          </DialogProvider>
                                                        </PromptStashProvider>
                                                      </LocalProvider>
                                                    </ThemeProvider>
                                                  </DataProvider>
                                                </SyncProvider>
                                              </ProjectProvider>
                                            </PermissionProvider>
                                          </SDKProvider>
                                        </PluginRuntimeProvider>
                                      </TuiConfigProvider>
                                    </RouteProvider>
                                  </ComposerSealProvider>
                                </ToastProvider>
                              </KVProvider>
                              </StartupPromptProvider>
                            </ArgsProvider>
                          </OpencodeKeymapProvider>
                        </ClipboardProvider>
                      </TuiStartupProvider>
                    </TuiTerminalEnvironmentProvider>
                  </TuiPathsProvider>
                </ErrorBoundary>
              </EpilogueProvider>
            </ExitProvider>
          )
        }, renderer)
      })
      yield* Deferred.await(shutdown)
      return { epilogue: exit.epilogue, reason: exit.reason }
    }),
  )
  yield* Effect.sync(() => {
    win32FlushInputBuffer()
    if (result.reason !== undefined) {
      ignoreClosedTerminal(process.stderr)
      process.stderr.write((cliErrorMessage(result.reason) ?? errorFormat(result.reason)) + "\n")
      process.exitCode = 1
    }
    if (result.epilogue) {
      ignoreClosedTerminal(process.stdout)
      process.stdout.write(result.epilogue + "\n")
    }
  })
})

// The plugins end with the screens they were started on, when those crash or when the TUI exits, whichever is first.
function endedOncePerStart(host: TuiPluginHost): TuiPluginHost {
  let ended: Promise<void> | undefined
  return {
    start(input) {
      ended = undefined
      return host.start(input)
    },
    // Also for a host that never started: a start that failed leaves it to end.
    dispose: () => (ended ??= host.dispose()),
  }
}

// A tab that was closed has no terminal left for its last words. Without a listener Bun reports the failed write as an
// unhandled rejection, one for every closed tab.
function ignoreClosedTerminal(stream: NodeJS.WriteStream) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EIO") throw error
  })
}

function App(props: { instant: Accessor<boolean>; onSnapshot?: () => Promise<string[]>; pluginHost: TuiPluginHost }) {
  const startup = useTuiStartup()
  const tuiConfig = useTuiConfig()
  const route = useRoute()
  const dimensions = useTerminalDimensions()
  const renderer = useRenderer()
  const dialog = useDialog()
  const local = useLocal()
  const kv = useKV()
  const chatVisibility = createSessionChatVisibility({
    sessionId: () => (route.data.type === "session" ? route.data.sessionID : undefined),
    baseline: () => TranscriptFilter.resolve(tuiConfig, kv),
    legacyThinking: () => kv.get("thinking_mode") ?? (kv.get("thinking_visibility") === true ? "show" : "hide"),
  })
  const keymap = useOpencodeKeymap()
  const event = useEvent()
  const sdk = useSDK()
  const toast = useToast()
  const themeState = useTheme()
  const { theme, mode, setMode, locked, lock, unlock } = themeState
  const sync = useSync()
  const project = useProject()
  const exit = useExit()
  const promptRef = usePromptRef()
  const pluginRuntime = usePluginRuntime()
  const attention = createTuiAttention({ renderer, config: tuiConfig, kv })
  const clipboard = useClipboard()
  const update = useUpdateNotification()
  const ids = createIdClick()
  const directories = createDirectoryClick()
  const textClicks = createClickHandlers<TuiTextClickEvent>()
  // A click on an ID outside a dialog is copied. One in what the AI or a tool
  // wrote goes to the plugins that asked for it first; one drawn as this
  // session's own footer or sidebar ID is always copied. A commit hash only
  // ever goes to the plugins: nothing is copied when none takes it.
  const idClick = onClick((evt: MouseEvent) => {
    if (dialog.stack.length > 0) return false
    const found = idUnder(renderer.currentRenderBuffer, evt)
    if (!found) {
      // A written time outside the transcript (a question, a notice) says what it was.
      const time = timeUnder(evt, true)
      if (!time) return false
      void DialogAlert.show(dialog, "Time", describeTime(time, Date.now(), tuiConfig.datetime_format))
      return true
    }
    const sessionID = route.data.type === "session" ? route.data.sessionID : undefined
    const ours =
      found.value === sessionID || (sessionID && sync.data.message[sessionID]?.some((x) => x.id === found.value))
    const target = { kind: found.kind, value: found.value, ...("before" in found ? { before: found.before } : {}) }
    if (found.kind === "commit") return ids.run({ target, context: { sessionID } })
    if ((found.own && ours) || !ids.run({ target, context: { sessionID } }))
      copyText(clipboard, toast.show, found.value)
    return true
  })

  const composerSeal = useComposerSeal()
  const admission = usePromptAdmission()
  let retiring = false
  const api = createTuiApi(
    createTuiApiAdapters({
      version: InstallationVersion,
      tuiConfig,
      dialog,
      keymap,
      kv,
      route,
      routes: pluginRuntime.routes,
      event,
      sdk,
      sync,
      local,
      theme: themeState,
      toast,
      renderer,
      attention,
      promptRef,
      composerSeal,
      promptSend: createPromptSend({ local, admission, sync, project }),
      Slot: pluginRuntime.Slot,
      click: { on: ids.on, onDirectory: directories.on, onText: textClicks.on },
      blocks: { register: pluginRuntime.registerBlock },
      sessionOptions: { register: pluginRuntime.registerSessionOptions },
      turnErrors: { register: pluginRuntime.registerTurnErrors },
      questions: { register: pluginRuntime.registerQuestions },
    }),
    (seal) => {
      if (!composerSeal?.commit(seal)) return { status: "stale" }
      if (!retiring) {
        retiring = true
        void exit()
      }
      return { status: "accepted" }
    },
  )
  const [ready, setReady] = createSignal(false)
  const progress = startup.progress
  const [progressText, setProgressText] = createSignal(progress?.summary())
  const [progressFinished, setProgressFinished] = createSignal(false)
  if (progress) {
    const unsubscribe = progress.subscribe(() => {
      setProgressText(progress.summary())
      setProgressFinished(!progress.running())
    })
    onCleanup(() => {
      unsubscribe()
      progress.close()
    })
  }
  // Restart on the crash screen mounts a new App: its plugins start on the new screens' API, never on the one that is gone.
  onCleanup(() => {
    props.pluginHost.dispose().catch((error) => console.error("Failed to dispose TUI plugins", error))
  })
  const pluginsStarted = progress?.start("Initialize terminal plugins")
  props.pluginHost
    .start({
      api,
      config: tuiConfig,
      runtime: pluginRuntime,
      dispose: () => attention.dispose(),
    })
    .catch((error) => {
      pluginsStarted?.("error")
      progress?.fail()
      console.error("Failed to load TUI plugins", error)
    })
    .finally(() => {
      pluginsStarted?.()
      setReady(true)
    })

  // The first prompt to mount, home or session, claims the instant startup
  // prompt. When none does (a plugin route, a plugin replacing the prompt),
  // the instant prompt is dropped after a grace period instead.
  createEffect(() => {
    if (!ready()) return
    function expire() {
      InstantPrompt.expireUnclaimed()
      if (InstantPrompt.active()) timer = setTimeout(expire, InstantPrompt.claimGrace())
    }
    let timer = setTimeout(expire, InstantPrompt.claimGrace())
    onCleanup(() => clearTimeout(timer))
  })

  // Let selection copy/dismiss win ahead of normal bindings when explicit copy is required.
  const offSelectionKeys = keymap.intercept(
    "key",
    ({ event }) => {
      if (!Flag.OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT) return
      Selection.handleSelectionKey(renderer, toast, event, clipboard, copyMode(tuiConfig))
    },
    { priority: 1 },
  )
  onCleanup(() => {
    offSelectionKeys()
    attention.dispose()
  })

  // Wire up console copy-to-clipboard via opentui's onCopySelection callback
  renderer.console.onCopySelection = async (text: string) => {
    if (!text || text.length === 0) return

    await clipboard
      .write?.(text)
      .then(() => toast.show({ message: "Copied to clipboard", variant: "info" }))
      .catch(toast.error)

    renderer.clearSelection()
  }
  const [terminalTitleEnabled, setTerminalTitleEnabled] = createSignal(kv.get("terminal_title_enabled", true))
  const [pasteSummaryEnabled, setPasteSummaryEnabled] = createSignal(
    kv.get("paste_summary_enabled", !sync.data.config.experimental?.disable_paste_summary),
  )

  // Update terminal window title based on current route and session
  createEffect(() => {
    if (!terminalTitleEnabled() || Flag.OPENCODE_DISABLE_TERMINAL_TITLE) return

    if (route.data.type === "home") {
      renderer.setTerminalTitle("OpenCode")
      return
    }

    if (route.data.type === "session") {
      const session = sync.session.get(route.data.sessionID)
      if (!session || isDefaultTitle(session.title)) {
        renderer.setTerminalTitle("OpenCode")
        return
      }

      const title = session.title.length > 40 ? session.title.slice(0, 37) + "…" : session.title
      renderer.setTerminalTitle(`OC | ${title}`)
      return
    }

    if (route.data.type === "plugin") {
      renderer.setTerminalTitle(`OC | ${route.data.id}`)
    }
  })

  const args = useArgs()
  const startupPrompt = useStartupPrompt()
  const [startupTarget, setStartupTarget] = createSignal(
    (args.fork || args.continue) ? undefined : args.sessionID ?? (route.data.type === "session" ? route.data.sessionID : null),
  )
  onMount(() => {
    batch(() => {
      if (args.agent) local.agent.set(args.agent)
      if (args.model) {
        const { providerID, modelID } = Model.parse(args.model)
        if (!providerID || !modelID)
          return toast.show({
            variant: "warning",
            message: `Invalid model format: ${args.model}`,
            duration: 3000,
          })
        local.model.set({ providerID, modelID }, { recent: true })
      }
      if (args.sessionID && !args.fork) {
        startupPrompt.sessionID = args.sessionID
        route.navigate({
          type: "session",
          sessionID: args.sessionID,
        })
      }
    })
  })

  async function openStartupSession(sessionID: string) {
    const bind = sdk.bindSessionOwner
    if (bind) {
      const task = () => bind(sessionID)
      await (progress ? progress.track("Bind startup session", task) : task()).catch(toast.error)
    }
    setStartupTarget(sessionID)
    startupPrompt.sessionID = sessionID
    InstantPrompt.continueIn(sessionID)
    route.navigate({ type: "session", sessionID })
  }

  function forkStartupSession(sessionID: string) {
    const finish = startup.progress?.start("Fork startup session")
    void sdk.client.session
      .fork({ sessionID, route: "tui:startup-fork" })
      .then((result) => {
        const forkID = result.data?.id
        if (forkID) return openStartupSession(forkID).then(() => finish?.())
        finish?.("error")
        progress?.fail()
        startupPrompt.giveBack()
        toast.show({ message: "Failed to fork session", variant: "error" })
      })
      .catch((error) => {
        finish?.("error")
        progress?.fail()
        startupPrompt.giveBack()
        toast.error(error)
      })
  }

  let continued = false
  createEffect(() => {
    // When using -c, session list is loaded in blocking phase, so we can navigate at "partial"
    if (continued || sync.status === "loading" || !args.continue) return
    if (sdk.bindSessionOwner && args.sessionID && args.fork) return
    const match = sync.data.session
      .toSorted((a, b) => b.time.updated - a.time.updated)
      .find((x) => x.parentID === undefined)?.id
    if (!match) {
      if (!args.sessionID) progress?.fail()
      // No session to continue: what was typed on the startup screen has nothing left to wait for.
      InstantPrompt.expireUnclaimed()
      return
    }
    continued = true
    if (args.fork) return forkStartupSession(match)
    void openStartupSession(match)
  })

  // Handle --session with --fork: wait for sync to be fully complete before forking
  // (session list loads in non-blocking phase for --session, so we must wait for "complete"
  // to avoid a race where reconcile overwrites the newly forked session)
  let forked = false
  createEffect(() => {
    if (forked || sync.status !== "complete" || !args.sessionID || !args.fork) return
    forked = true
    forkStartupSession(args.sessionID)
  })

  const startupRouteReady = () => {
    if (!ready() || props.instant() || sync.status === "loading" || !local.model.ready) return false
    const expected = startupTarget()
    return route.data.type === "session"
      ? expected === route.data.sessionID && sync.session.hydrated(expected)
      : route.data.type === "home" && expected === null
  }
  const startupSessionFailed = (sessionID: string) => {
    if (startupTarget() === sessionID) progress?.fail()
  }
  if (progress) {
    createEffect(() => {
      const expected = startupTarget()
      if (expected && sync.data.history_error[expected] !== undefined) startupSessionFailed(expected)
    })
    const target = () => route.data.type === "session" ? route.data.sessionID : null
    let eligible: string | null | undefined
    const beforeFrame = async () => {
      eligible = !progressFinished() && startupRouteReady() ? target() : undefined
    }
    const detach = () => {
      renderer.removeFrameCallback(beforeFrame)
      renderer.off(CliRenderEvents.FRAME, presented)
    }
    const presented = () => {
      if (eligible === undefined || eligible !== target() || !startupRouteReady()) return
      detach()
      progress.markUsableFrame()
    }
    renderer.setFrameCallback(beforeFrame)
    renderer.on(CliRenderEvents.FRAME, presented)
    createEffect(() => {
      if (progressFinished()) detach()
      else if (startupRouteReady()) renderer.requestRender()
    })
    onCleanup(detach)
  }

  createEffect(
    on(
      () => sync.status === "complete" && sync.data.provider.length === 0,
      (isEmpty, wasEmpty) => {
        // only trigger when we transition into an empty-provider state
        if (!isEmpty || wasEmpty) return
        dialog.replace(() => <DialogProviderList />)
      },
    ),
  )

  const connected = useConnected()
  const currentWorktreeWorkspace = createMemo(() => {
    const workspaceID = project.workspace.current()
    if (!workspaceID) return
    const workspace = project.workspace.get(workspaceID)
    if (workspace?.type !== "worktree" || !workspace.directory) return
    return workspace
  })
  const appCommands = createMemo(() =>
    [
      {
        name: COMMAND_PALETTE_COMMAND,
        title: "Show command palette",
        category: "System",
        hidden: true,
        run: () => {
          dialog.replace(() => <CommandPaletteDialog />)
        },
      },
      {
        name: "session.list",
        title: "Switch session",
        category: "Session",
        suggested: sync.data.session.length > 0,
        slashName: "sessions",
        slashAliases: ["resume", "continue"],
        run: () => {
          dialog.replace(() => <DialogSessionList />)
        },
      },
      {
        name: "session.new",
        title: "New session",
        suggested: route.data.type === "session",
        category: "Session",
        slashName: "new",
        slashAliases: ["clear"],
        run: () => {
          route.navigate({
            type: "home",
          })
          dialog.clear()
        },
      },
      {
        name: "workspace.copy_path",
        title: "Copy worktree path",
        category: "Workspace",
        enabled: () => currentWorktreeWorkspace() !== undefined,
        run: async () => {
          const workspace = currentWorktreeWorkspace()
          if (!workspace?.directory) return
          await clipboard
            .write?.(workspace.directory)
            .then(() => toast.show({ message: "Copied worktree path", variant: "info" }))
            .catch(toast.error)
          dialog.clear()
        },
      },
      {
        name: "workspace.list",
        title: "Manage workspaces",
        category: "Workspace",
        hidden: !Flag.OPENCODE_EXPERIMENTAL_WORKSPACES,
        slashName: "workspaces",
        run: () => {
          dialog.replace(() => <DialogWorkspaceList />)
        },
      },
      ...Array.from({ length: 9 }, (_, i) => ({
        name: `session.quick_switch.${i + 1}`,
        title: `Switch to session in quick slot ${i + 1}`,
        category: "Session",
        hidden: true,
        run: () => {
          local.session.quickSwitch(i + 1)
        },
      })),
      {
        name: "model.list",
        title: "Switch model",
        suggested: true,
        category: "Agent",
        slashName: "models",
        // Bias /mo toward /models over /move without changing global fuzzy scoring.
        slashAliases: ["mo"],
        run: () => {
          dialog.replace(() => <DialogModel />)
        },
      },
      // What cycles the agent, model or variant needs a prompt to show it: during a permission or on a subagent's screen
      // the change would go unseen, and the next prompt would be sent on it.
      {
        name: "model.cycle_recent",
        title: "Model cycle",
        category: "Agent",
        hidden: true,
        run: () => {
          if (promptRef.current) local.model.cycle(1)
        },
      },
      {
        name: "model.cycle_recent_reverse",
        title: "Model cycle reverse",
        category: "Agent",
        hidden: true,
        run: () => {
          if (promptRef.current) local.model.cycle(-1)
        },
      },
      {
        name: "model.cycle_favorite",
        title: "Favorite cycle",
        category: "Agent",
        hidden: true,
        run: () => {
          if (promptRef.current) local.model.cycleFavorite(1)
        },
      },
      {
        name: "model.cycle_favorite_reverse",
        title: "Favorite cycle reverse",
        category: "Agent",
        hidden: true,
        run: () => {
          if (promptRef.current) local.model.cycleFavorite(-1)
        },
      },
      {
        name: "agent.list",
        title: "Switch agent",
        category: "Agent",
        slashName: "agents",
        run: () => {
          dialog.replace(() => <DialogAgent />)
        },
      },
      {
        name: "mcp.list",
        title: "Toggle MCPs",
        category: "Agent",
        slashName: "mcps",
        run: () => {
          dialog.replace(() => <DialogMcp />)
        },
      },
      {
        name: "agent.cycle",
        title: "Agent cycle",
        category: "Agent",
        hidden: true,
        run: () => {
          if (promptRef.current) local.agent.move(1)
        },
      },
      {
        name: "variant.cycle",
        title: "Variant cycle",
        category: "Agent",
        run: () => {
          if (promptRef.current) local.model.variant.cycle()
        },
      },
      {
        name: "variant.list",
        title: "Switch model variant",
        category: "Agent",
        hidden: local.model.variant.list().length === 0,
        slashName: "variants",
        run: () => {
          if (local.model.variant.list().length === 0) {
            return toast.show({
              title: "No variants available",
              message: "The current model does not support any variants.",
              variant: "info",
            })
          }
          dialog.replace(() => <DialogVariant />)
        },
      },
      {
        name: "agent.cycle.reverse",
        title: "Agent cycle reverse",
        category: "Agent",
        hidden: true,
        run: () => {
          if (promptRef.current) local.agent.move(-1)
        },
      },
      {
        name: "provider.connect",
        title: "Connect provider",
        suggested: !connected(),
        slashName: "connect",
        run: () => {
          dialog.replace(() => <DialogProviderList />)
        },
        category: "Provider",
      },
      ...(sync.data.console_state.switchableOrgCount > 1
        ? [
            {
              name: "console.org.switch",
              title: "Switch org",
              suggested: Boolean(sync.data.console_state.activeOrgName),
              slashName: "org",
              slashAliases: ["orgs", "switch-org"],
              run: () => {
                dialog.replace(() => <DialogConsoleOrg />)
              },
              category: "Provider",
            },
          ]
        : []),
      {
        name: "opencode.status",
        title: "View status",
        slashName: "status",
        run: () => {
          dialog.replace(() => <DialogStatus />)
        },
        category: "System",
      },
      ...(update.open
        ? [
            {
              name: "opencode.update",
              title: "Update OpenCode",
              slashName: "update",
              run: () => update.open?.(),
              category: "System",
            },
          ]
        : []),
      {
        name: "opencode.debug",
        title: "View debug info",
        slashName: "debug",
        run: () => {
          dialog.replace(() => <DialogDebug />)
        },
        category: "System",
      },
      {
        name: "theme.switch",
        title: "Switch theme",
        slashName: "themes",
        run: () => {
          dialog.replace(() => <DialogThemeList />)
        },
        category: "System",
      },
      {
        name: "theme.switch_mode",
        title: mode() === "dark" ? "Switch to light mode" : "Switch to dark mode",
        run: () => {
          setMode(mode() === "dark" ? "light" : "dark")
          dialog.clear()
        },
        category: "System",
      },
      {
        name: "theme.mode.lock",
        title: locked() ? "Unlock theme mode" : "Lock theme mode",
        run: () => {
          if (locked()) unlock()
          else lock()
          dialog.clear()
        },
        category: "System",
      },
      {
        name: "help.show",
        title: "Help",
        slashName: "help",
        run: () => {
          dialog.replace(() => <DialogHelp />)
        },
        category: "System",
      },
      {
        name: "docs.open",
        title: "Open docs",
        run: () => {
          openUrl("https://opencode.ai/docs").catch(() => {})
          dialog.clear()
        },
        category: "System",
      },
      {
        name: "app.exit",
        title: "Exit the app",
        slashName: "exit",
        slashAliases: ["quit", "q"],
        run: () => exit(),
        category: "System",
      },
      {
        name: "app.debug",
        title: "Toggle debug panel",
        category: "System",
        run: () => {
          renderer.toggleDebugOverlay()
          dialog.clear()
        },
      },
      {
        name: "app.console",
        title: "Toggle console",
        category: "System",
        run: () => {
          renderer.console.toggle()
          dialog.clear()
        },
      },
      {
        name: "app.heap_snapshot",
        title: "Write heap snapshot",
        category: "System",
        run: async () => {
          const files = await props.onSnapshot?.()
          toast.show({
            variant: "info",
            message: `Heap snapshot written to ${files?.join(", ")}`,
            duration: 5000,
          })
          dialog.clear()
        },
      },
      {
        name: "terminal.suspend",
        title: "Suspend terminal",
        category: "System",
        hidden: true,
        enabled: process.platform !== "win32",
        run: () => {
          renderer.suspend()
          process.once("SIGCONT", () => renderer.resume())
          process.kill(0, "SIGTSTP")
        },
      },
      {
        name: "terminal.title.toggle",
        title: terminalTitleEnabled() ? "Disable terminal title" : "Enable terminal title",
        category: "System",
        run: () => {
          setTerminalTitleEnabled((prev) => {
            const next = !prev
            kv.set("terminal_title_enabled", next)
            if (!next) renderer.setTerminalTitle("")
            return next
          })
          dialog.clear()
        },
      },
      {
        name: "app.toggle.animations",
        title: kv.get("animations_enabled", true) ? "Disable animations" : "Enable animations",
        category: "System",
        run: () => {
          kv.set("animations_enabled", !kv.get("animations_enabled", true))
          dialog.clear()
        },
      },
      {
        name: "app.toggle.file_context",
        title: kv.get("file_context_enabled", true) ? "Disable file context" : "Enable file context",
        category: "System",
        run: () => {
          kv.set("file_context_enabled", !kv.get("file_context_enabled", true))
          dialog.clear()
        },
      },
      {
        name: "app.toggle.diffwrap",
        title: kv.get("diff_wrap_mode", "word") === "word" ? "Disable diff wrapping" : "Enable diff wrapping",
        category: "System",
        run: () => {
          const current = kv.get("diff_wrap_mode", "word")
          kv.set("diff_wrap_mode", current === "word" ? "none" : "word")
          dialog.clear()
        },
      },
      {
        name: "app.toggle.copy_mode",
        title: `Switch copy mode (${copyMode(tuiConfig) === "shown" ? "as shown" : "expanded"})`,
        category: "System",
        run: () => {
          toast.show({
            message:
              toggleCopyMode(tuiConfig) === "expanded"
                ? "Copying collapsed parts in full until opencode exits"
                : "Copying what the screen shows until opencode exits",
            variant: "info",
          })
          dialog.clear()
        },
      },
      {
        name: "app.toggle.paste_summary",
        title: pasteSummaryEnabled() ? "Disable paste summary" : "Enable paste summary",
        category: "System",
        run: () => {
          setPasteSummaryEnabled((prev) => {
            const next = !prev
            kv.set("paste_summary_enabled", next)
            return next
          })
          dialog.clear()
        },
      },
      {
        name: "app.toggle.session_directory_filter",
        title: kv.get("session_directory_filter_enabled", true)
          ? "Disable session directory filtering"
          : "Enable session directory filtering",
        category: "System",
        run: async () => {
          kv.set("session_directory_filter_enabled", !kv.get("session_directory_filter_enabled", true))
          await sync.session.refresh()
          dialog.clear()
        },
      },
      {
        name: "permission.mode",
        title:
          local.permission.mode === "auto" ? "Disable auto-approve permissions" : "Enable auto-approve permissions",
        category: "System",
        run: () => {
          local.permission.toggle()
          dialog.clear()
        },
      },
    ].map((command) => ({
      namespace: "palette",
      ...command,
    })),
  )

  useBindings(() => ({
    commands: appCommands(),
  }))

  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    bindings: tuiConfig.keybinds.gather("app", appBindingCommands),
  }))

  useBindings(() => ({
    bindings: tuiConfig.keybinds.gather("app.global", appGlobalBindingCommands),
  }))

  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    enabled: () => {
      const current = promptRef.current
      if (!current?.focused) return true
      return current.current.input === ""
    },
    bindings: tuiConfig.keybinds.gather("app_exit", ["app.exit"]),
  }))

  event.on("tui.command.execute", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    keymap.dispatchCommand(evt.properties.command)
  })

  event.on("tui.toast.show", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    toast.show({
      title: evt.properties.title,
      message: evt.properties.message,
      variant: evt.properties.variant,
      duration: evt.properties.duration,
    })
  })

  event.on("tui.session.select", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    route.navigate({
      type: "session",
      sessionID: evt.properties.sessionID,
    })
  })

  event.on("session.deleted", (evt) => {
    if (route.data.type === "session" && route.data.sessionID === evt.properties.info.id) {
      route.navigate({ type: "home" })
      toast.show({
        variant: "info",
        message: "The current session was deleted",
      })
    }
  })

  event.on("session.error", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    const error = evt.properties.error
    if (error && typeof error === "object" && error.name === "MessageAbortedError") return

    toast.show({
      variant: "error",
      message: error
        ? describeTurnError(pluginRuntime.turnErrors(), { sessionID: evt.properties.sessionID, error, newest: false }).title
        : "Unknown error",
      duration: 5000,
    })
  })

  const plugin = createMemo(() => {
    if (!ready()) return
    if (route.data.type !== "plugin") return
    const render = pluginRuntime.routes.get(route.data.id)
    if (!render) return <PluginRouteMissing id={route.data.id} onHome={() => route.navigate({ type: "home" })} />
    return render({ params: route.data.data })
  })

  return (
    <box
      width={dimensions().width}
      height={dimensions().height}
      flexDirection="column"
      backgroundColor={theme.background}
      onMouseDown={(evt) => {
        idClick.onMouseDown(evt)
        if (!Flag.OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT) return
        if (evt.button !== MouseButton.RIGHT) return

        if (!Selection.copy(renderer, toast, clipboard, copyMode(tuiConfig))) return
        evt.preventDefault()
        evt.stopPropagation()
      }}
      onMouseUp={(evt) => {
        if (idClick.onMouseUp(evt)) return
        if (!Flag.OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT) Selection.copy(renderer, toast, clipboard, copyMode(tuiConfig))
      }}
      // The release of a drag selection comes as a drag end, which runs no click handler on the way up.
      onMouseDragEnd={() => {
        if (!Flag.OPENCODE_EXPERIMENTAL_DISABLE_COPY_ON_SELECT) Selection.copy(renderer, toast, clipboard, copyMode(tuiConfig))
      }}
    >
      <Show when={Flag.OPENCODE_SHOW_TTFD}>
        <TimeToFirstDraw />
      </Show>
      <Show when={ready()}>
        <box flexGrow={1} minHeight={0} flexDirection="column">
          <Switch>
            <Match when={route.data.type === "home"}>
              <DirectoryClickContext.Provider value={directories}>
                <Home />
              </DirectoryClickContext.Provider>
            </Match>
            <Match when={route.data.type === "session"}>
              <Show when={route.data.type === "session" ? route.data.sessionID : undefined} keyed>
                {(_) => <Session textClicks={textClicks} chatVisibility={chatVisibility} onStartupFailure={progress ? startupSessionFailed : undefined} />}
              </Show>
            </Match>
          </Switch>
          {plugin()}
        </box>
        <box flexShrink={0}>
          <pluginRuntime.Slot name="app_bottom" />
        </box>
        <pluginRuntime.Slot name="app" />
      </Show>
      <Show when={!startup.skipInitialLoading && !props.instant() && (!progress || (!progressFinished() && !startupRouteReady()))}>
        <StartupLoading
          ready={progress ? progressFinished : ready}
          progress={progress ? progressText : undefined}
        />
      </Show>
    </box>
  )
}
