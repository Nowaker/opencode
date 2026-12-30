import type {
  TuiMessageBlock,
  TuiPluginApi,
  TuiQuestionsSource,
  TuiSessionOptionsSource,
  TuiPluginInstallOptions,
  TuiPluginInstallResult,
  TuiPluginStatus,
  TuiTurnErrorSource,
} from "@opencode-ai/plugin/tui"
import type { TuiConfig } from "../config"
import { createContext, createSignal, useContext, type JSX, type ParentProps } from "solid-js"
import { createPluginRoutes } from "./api"
import { createSlots, type HostSlots } from "./slots"

export function createPluginRuntime() {
  const [commands, setCommands] = createSignal<PluginRuntimeCommands>(emptyCommands)
  const [status, setStatus] = createSignal<ReadonlyArray<TuiPluginStatus>>([])
  const slots = createSlots()
  const [blocks, setBlocks] = createSignal<ReadonlyArray<TuiMessageBlock>>([])
  const [optionSources, setOptionSources] = createSignal<ReadonlyArray<TuiSessionOptionsSource>>([])
  const [errorSources, setErrorSources] = createSignal<ReadonlyArray<TuiTurnErrorSource>>([])
  const [questionSources, setQuestionSources] = createSignal<ReadonlyArray<TuiQuestionsSource>>([])

  return {
    Slot: slots.Slot,
    routes: createPluginRoutes(),
    commands,
    status,
    blocks,
    registerBlock(block: TuiMessageBlock) {
      const entry = { open: block.open, close: block.close, format: block.format }
      setBlocks((list) => [...list, entry])
      return () => setBlocks((list) => list.filter((item) => item !== entry))
    },
    sessionOptions: () => optionSources().at(-1),
    registerSessionOptions(source: TuiSessionOptionsSource) {
      const entry = { ...source }
      setOptionSources((list) => [...list, entry])
      return () => setOptionSources((list) => list.filter((item) => item !== entry))
    },
    turnErrors: () => errorSources().at(-1),
    registerTurnErrors(source: TuiTurnErrorSource) {
      const entry = { ...source }
      setErrorSources((list) => [...list, entry])
      return () => setErrorSources((list) => list.filter((item) => item !== entry))
    },
    questions: () => questionSources().at(-1),
    registerQuestions(source: TuiQuestionsSource) {
      const entry = { ...source }
      setQuestionSources((list) => [...list, entry])
      return () => setQuestionSources((list) => list.filter((item) => item !== entry))
    },
    update(input: { commands?: PluginRuntimeCommands; status?: ReadonlyArray<TuiPluginStatus> }) {
      if (input.commands) setCommands(input.commands)
      if (input.status) setStatus(input.status)
    },
    clear() {
      setCommands(emptyCommands)
      setStatus([])
      setBlocks([])
      setOptionSources([])
      setErrorSources([])
      setQuestionSources([])
      slots.clear()
    },
    setupSlots(api: TuiPluginApi, sidebar?: TuiConfig.Sidebar): HostSlots {
      return slots.setup(api, sidebar)
    },
  }
}

export type PluginRuntimeCommands = {
  activate: (id: string) => Promise<boolean>
  deactivate: (id: string) => Promise<boolean>
  add: (spec: string) => Promise<boolean>
  install: (spec: string, options?: TuiPluginInstallOptions) => Promise<TuiPluginInstallResult>
}

const emptyCommands: PluginRuntimeCommands = {
  async activate() {
    return false
  },
  async deactivate() {
    return false
  },
  async add() {
    return false
  },
  async install() {
    return { ok: false, message: "Plugin runtime is not available." }
  },
}

export type PluginRuntime = ReturnType<typeof createPluginRuntime>

export type TuiPluginHost = {
  start(input: {
    api: TuiPluginApi
    config: TuiConfig.Resolved
    runtime: PluginRuntime
    dispose?: () => void
  }): Promise<void>
  dispose(): Promise<void>
}

const Context = createContext<PluginRuntime>()

export function PluginRuntimeProvider(props: ParentProps<{ value: PluginRuntime }>): JSX.Element {
  return <Context.Provider value={props.value}>{props.children}</Context.Provider>
}

export function usePluginRuntime() {
  const runtime = useContext(Context)
  if (!runtime) throw new Error("usePluginRuntime must be used within PluginRuntimeProvider")
  return runtime
}
