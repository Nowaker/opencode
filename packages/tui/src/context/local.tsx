import { createStore, unwrap } from "solid-js/store"
import { createSimpleContext } from "./helper"
import { batch, createEffect, createMemo, createSignal, untrack } from "solid-js"
import { useSync } from "./sync"
import { useEvent } from "./event"
import path from "path"
import { useTuiPaths } from "./runtime"
import { useArgs } from "./args"
import { useSDK } from "./sdk"
import { RGBA } from "@opentui/core"
import { readJson, readSmallJsonSync, writeJsonAtomic } from "../util/persistence"
import { useTheme } from "./theme"
import { useToast } from "../ui/toast"
import { useRoute } from "./route"
import { usePermission } from "./permission"
import { useTuiConfig } from "../config"
import { AgentDisplay } from "../util/agent-display"
import { Locale } from "../util/locale"

export type LocalTheme = {
  secondary: RGBA
  accent: RGBA
  success: RGBA
  warning: RGBA
  primary: RGBA
  error: RGBA
  info: RGBA
}

export function parseModel(model: string) {
  const [providerID, ...rest] = model.split("/")
  return {
    providerID: providerID,
    modelID: rest.join("/"),
  }
}

/**
 * A model whose requests Meridian writes to a file instead of sending (`x-meridian-debug: capture`):
 * it answers nothing real, so it never becomes the model a session without one starts on.
 */
export function capturesOnly(headers: Record<string, string> | undefined) {
  return Object.entries(headers ?? {}).some(
    ([name, value]) => name.toLowerCase() === "x-meridian-debug" && value.trim().toLowerCase() === "capture",
  )
}

/** `recent` with `model` first. A capture model is left out: the first valid entry is the default model. */
export function recentModels(
  model: { providerID: string; modelID: string },
  recent: { providerID: string; modelID: string }[],
  captures = false,
) {
  if (captures) return recent
  const seen = new Set<string>()
  return [model, ...recent]
    .filter((item) => {
      const key = `${item.providerID}/${item.modelID}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, 10)
    .map((item) => ({ providerID: item.providerID, modelID: item.modelID }))
}

/** An agent, model and variant a session's row or a message in it names; variant "default" only where a message says so. */
export type SessionPick = { agent?: string; model?: { providerID: string; modelID: string; variant?: string } }

type ModelRef = { providerID: string; modelID: string }

/**
 * A model picked for an agent, with its variant as part of the same value: a named one; "default" where somebody picked
 * the model's default; null where nobody picked one, so that the engine applies the agent's own; undefined until
 * model.json is read, where the variant last chosen for the model counts.
 */
type ModelPick = { model: ModelRef; variant?: string | null }

/** What is picked on one screen, a session or home: the agent, and for each agent a model was set for there, that. */
type ScreenPick = { agent?: string; on: Record<string, ModelPick | undefined> }

/** A prompt sent on the pick `as`, and the `pick`, `missed` and `follows` the session had before it. */
type Sent = { draftID: string; as: string; pick?: string; missed?: SessionPick; follows?: number }

/** The session choice a prompt last followed. */
type Adopted = {
  /** Whether a choice of the session was followed at all. */
  known?: boolean
  /** Whether its history was read since; a message after that is new. */
  loaded?: boolean
  row?: string
  message?: string
  /** When that message was created. */
  at?: number
  /** What that message chose; a copy of it under another ID chooses nothing new. */
  choice?: string
  /** `chosen()` as it was last followed or sent on; a different one now was made by hand. */
  pick?: string
  /** How often `pick` was set by following a choice; a prompt sent on a pick does not count. */
  follows?: number
  /** The newest change a pick made by hand kept out. It is followed once the person goes back to `pick`. */
  missed?: SessionPick
  /** The last prompts sent, and what each let go of: the server can still refuse one and give the draft back. */
  sent?: readonly Sent[]
  /** The pick a screen started with, or was last sent on, where no choice of a session was followed: home, an empty fork. */
  opened?: string
  /** `chosen()` as a session's screen started, once what it depends on had loaded; it stands for `pick` until a choice of the session is followed or sent on. */
  first?: string
  /** Whether the screen was left with a pick made by hand that no prompt was sent on. */
  unsent?: boolean
  /** Deleted while on screen; its pick goes once the screen is left. */
  deleted?: boolean
}

const HOME = "home"
// Sessions whose pick is kept although nothing in it is unsent; reopened later, a session follows its own history again.
const MAX_IDLE_PICKS = 100
// Prompts on their way at once whose refusal still gives a pick made by hand its hold back.
const MAX_SENT = 10
const plain = (model: ModelRef): ModelRef => ({ providerID: model.providerID, modelID: model.modelID })
const sameModel = (a: ModelRef, b: ModelRef) => a.providerID === b.providerID && a.modelID === b.modelID
const pickKey = (agent: string | undefined, model: ModelRef | undefined, variant: string | undefined) =>
  [agent, model?.providerID, model?.modelID, variant].join("\0")

export const {
  use: useLocal,
  provider: LocalProvider,
  context: LocalContext,
} = createSimpleContext({
  name: "Local",
  init: () => {
    const sync = useSync()
    const sdk = useSDK()
    const toast = useToast()
    const theme = useTheme().theme
    const route = useRoute()
    const paths = useTuiPaths()
    const args = useArgs()
    const event = useEvent()
    const permission = usePermission()
    const tuiConfig = useTuiConfig()

    function isModelValid(model: { providerID: string; modelID: string }) {
      const provider = sync.data.provider.find((item) => item.id === model.providerID)
      return !!provider?.models[model.modelID]
    }

    function getFirstValidModel(...modelFns: (() => { providerID: string; modelID: string } | undefined)[]) {
      for (const modelFn of modelFns) {
        const model = modelFn()
        if (!model) continue
        if (isModelValid(model)) return model
      }
    }

    // Each session has its own pick, and home has one. The pickers read and write the one of the screen that is open.
    const [picks, setPicks] = createStore<{ screen: string; of: Record<string, ScreenPick | undefined> }>({
      screen: HOME,
      of: { [HOME]: { on: {} } },
    })
    const screen = (): ScreenPick => picks.of[picks.screen] ?? { on: {} }

    function createAgent() {
      // With subagent.prompt, a subagent's screen also offers the subagent's own agent, so its prompt keeps it.
      const subagent = createMemo(() => {
        if (!tuiConfig.subagent?.prompt || route.data.type !== "session") return
        const sessionID = route.data.sessionID
        const session = sync.session.get(sessionID)
        if (!session?.parentID) return
        const messages = sync.data.message[sessionID] ?? []
        return messages.findLast((message) => message.role === "user")?.agent ?? session.agent
      })
      const agents = createMemo(() =>
        sync.data.agent.filter((agent) => (agent.mode !== "subagent" || agent.name === subagent()) && !agent.hidden),
      )
      const visibleAgents = createMemo(() => sync.data.agent.filter((agent) => !agent.hidden))
      const display = AgentDisplay.resolve(tuiConfig.agent_display)
      // Hidden agents too: a hidden subagent can still be named in a task card or a subagent footer.
      const catalog = createMemo(() => sync.data.agent.map((agent) => agent.name))
      const colors = createMemo(() => [
        theme.secondary,
        theme.accent,
        theme.success,
        theme.warning,
        theme.primary,
        theme.error,
        theme.info,
      ])
      return {
        list() {
          return agents()
        },
        current() {
          return agents().find((x) => x.name === screen().agent) ?? agents().at(0)
        },
        /** The agent as it was set, also while the server does not list it. */
        chosen() {
          return screen().agent ?? agents().at(0)?.name
        },
        set(name: string) {
          if (!agents().some((x) => x.name === name))
            return toast.show({
              variant: "warning",
              message: `Agent not found: ${name}`,
              duration: 3000,
            })
          setPicks("of", picks.screen, "agent", name)
        },
        move(direction: 1 | -1) {
          batch(() => {
            const current = this.current()
            if (!current) return
            let next = agents().findIndex((x) => x.name === current.name) + direction
            if (next < 0) next = agents().length - 1
            if (next >= agents().length) next = 0
            const value = agents()[next]
            setPicks("of", picks.screen, "agent", value.name)
          })
        },
        // How tui.json agent_display draws agents on a surface.
        display<Surface extends AgentDisplay.Surface>(surface: Surface) {
          return display[surface]
        },
        // Every agent name the TUI knows: what agent_display's shortening checks for names that would look alike.
        names() {
          return catalog()
        },
        // The text an agent shows as on a surface, undefined when that surface names no agent.
        label(name: string, surface: AgentDisplay.Surface) {
          const shown = AgentDisplay.name(name, display[surface].name, catalog())
          return shown === undefined ? undefined : Locale.titlecase(shown)
        },
        color(name: string) {
          const index = visibleAgents().findIndex((x) => x.name === name)
          if (index === -1) return colors()[0]
          const agent = visibleAgents()[index]

          if (agent?.color) {
            const color = agent.color
            if (color.startsWith("#")) return RGBA.fromHex(color)
            // already validated by config, just satisfying TS here
            return theme[color as keyof typeof theme] as RGBA
          }
          return colors()[index % colors().length]
        },
      }
    }

    const agent = createAgent()

    function createModel() {
      // Says that a person chose the model, until `taken` by the draft sent on it. A model chosen since has a mark of its own.
      let mark: { taken?: string } | undefined
      const [modelStore, setModelStore] = createStore<{
        ready: boolean
        model: Record<
          string,
          {
            providerID: string
            modelID: string
          }
        >
        recent: {
          providerID: string
          modelID: string
        }[]
        favorite: {
          providerID: string
          modelID: string
        }[]
        variant: Record<string, string | undefined>
      }>({
        ready: false,
        model: {},
        recent: [],
        favorite: [],
        variant: {},
      })

      const filePath = path.join(paths.state, "model.json")
      const state = {
        pending: false,
      }

      function recentsWith(model: { providerID: string; modelID: string }) {
        const info = sync.data.provider.find((item) => item.id === model.providerID)?.models[model.modelID]
        return recentModels(model, modelStore.recent, capturesOnly(info?.headers))
      }

      function save() {
        if (!modelStore.ready) {
          state.pending = true
          return
        }
        state.pending = false
        void writeJsonAtomic(filePath, {
          recent: modelStore.recent,
          favorite: modelStore.favorite,
          variant: modelStore.variant,
        }).catch((error) => console.error("Failed to write model state", { error }))
      }

      function load(x: unknown) {
        if (!x || typeof x !== "object") return
        const value = x as Record<string, unknown>
        if (Array.isArray(value.recent)) setModelStore("recent", value.recent)
        if (Array.isArray(value.favorite)) setModelStore("favorite", value.favorite)
        if (typeof value.variant === "object" && value.variant !== null)
          setModelStore("variant", value.variant as Record<string, string | undefined>)
      }
      // Read before the first frame: read any later, the prompt's line is drawn once without the picked variant.
      const saved = readSmallJsonSync(filePath)
      if (saved) {
        load(saved.value)
        setModelStore("ready", true)
      } else
        readJson<unknown>(filePath)
          .then(load)
          .catch(() => {})
          .finally(() => {
            setModelStore("ready", true)
            if (state.pending) save()
          })

      const fallbackModel = createMemo(() => {
        if (args.model) {
          const { providerID, modelID } = parseModel(args.model)
          if (isModelValid({ providerID, modelID })) {
            return {
              providerID,
              modelID,
            }
          }
        }

        if (sync.data.config.model) {
          const { providerID, modelID } = parseModel(sync.data.config.model)
          if (isModelValid({ providerID, modelID })) {
            return {
              providerID,
              modelID,
            }
          }
        }

        for (const item of modelStore.recent) {
          if (isModelValid(item)) {
            return item
          }
        }

        const provider = sync.data.provider[0]
        if (!provider) return undefined
        const defaultModel = sync.data.provider_default[provider.id]
        const firstModel = Object.values(provider.models)[0]
        const model = defaultModel ?? firstModel?.id
        if (!model) return undefined
        return {
          providerID: provider.id,
          modelID: model,
        }
      })

      function modelFor(a: ReturnType<typeof agent.current>) {
        return (
          getFirstValidModel(
            () => a && screen().on[a.name]?.model,
            () => a && modelStore.model[a.name],
            () => a && a.model,
            fallbackModel,
          ) ?? undefined
        )
      }

      const currentModel = createMemo(() => modelFor(agent.current()))

      /** The variant last chosen for a model, on any screen. model.json says "default" without anybody's pick too. */
      function remembered(model: ModelRef) {
        const variant = modelStore.variant[`${model.providerID}/${model.modelID}`]
        return variant === "default" ? undefined : variant
      }

      /** The variant picked for a model on this screen, "default" included; undefined where nobody picked one. */
      function pickedVariant(name: string | undefined, model: ModelRef) {
        const own = name === undefined ? undefined : screen().on[name]
        if (own?.variant !== undefined && sameModel(own.model, model)) return own.variant ?? undefined
        return remembered(model)
      }

      function setModel(name: string, model: ModelRef) {
        const own = screen().on[name]
        const kept = own && sameModel(own.model, model) ? own.variant : undefined
        const variant = kept !== undefined ? kept : modelStore.ready ? (remembered(model) ?? null) : undefined
        // Copies: setting an object into a store changes the one that is there, which a prompt being sent may hold.
        setModelStore("model", name, plain(model))
        setPicks("of", picks.screen, "on", name, { model: plain(model), variant })
      }

      function variantsOf(model: { providerID: string; modelID: string }) {
        const info = sync.data.provider.find((item) => item.id === model.providerID)?.models[model.modelID]
        return info?.variants ? Object.keys(info.variants) : []
      }

      return {
        current: currentModel,
        valid: isModelValid,
        /** The model set for this agent and that model's variant, also while the server does not list them. */
        chosen(name: string | undefined) {
          const set = name === undefined ? undefined : (screen().on[name]?.model ?? modelStore.model[name])
          const model = set ?? currentModel()
          return { model: set, variant: model && pickedVariant(name, model) }
        },
        /** The model a switch to this agent would select. */
        forAgent(name: string) {
          return modelFor(agent.list().find((x) => x.name === name))
        },
        variants: variantsOf,
        get ready() {
          return modelStore.ready
        },
        recent() {
          return modelStore.recent
        },
        favorite() {
          return modelStore.favorite
        },
        parsed: createMemo(() => {
          const value = currentModel()
          if (!value) {
            return {
              provider: "Connect a provider",
              model: "No provider selected",
              reasoning: false,
            }
          }
          const provider = sync.data.provider.find((item) => item.id === value.providerID)
          const info = provider?.models[value.modelID]
          return {
            provider: provider?.name ?? value.providerID,
            model: info?.name ?? value.modelID,
            reasoning: info?.capabilities?.reasoning ?? false,
          }
        }),
        cycle(direction: 1 | -1) {
          const current = currentModel()
          if (!current) return
          const recent = modelStore.recent
          const index = recent.findIndex((x) => x.providerID === current.providerID && x.modelID === current.modelID)
          if (index === -1) return
          let next = index + direction
          if (next < 0) next = recent.length - 1
          if (next >= recent.length) next = 0
          const val = recent[next]
          if (!val) return
          const a = agent.current()
          if (!a) return
          mark = {}
          setModel(a.name, val)
        },
        cycleFavorite(direction: 1 | -1) {
          const favorites = modelStore.favorite.filter((item) => isModelValid(item))
          if (!favorites.length) {
            toast.show({
              variant: "info",
              message: "Add a favorite model to use this shortcut",
              duration: 3000,
            })
            return
          }
          const current = currentModel()
          let index = -1
          if (current) {
            index = favorites.findIndex((x) => x.providerID === current.providerID && x.modelID === current.modelID)
          }
          if (index === -1) {
            index = direction === 1 ? 0 : favorites.length - 1
          } else {
            index += direction
            if (index < 0) index = favorites.length - 1
            if (index >= favorites.length) index = 0
          }
          const next = favorites[index]
          if (!next) return
          const a = agent.current()
          if (!a) return
          mark = {}
          setModel(a.name, next)
          setModelStore("recent", recentsWith(next))
          save()
        },
        get mark() {
          return mark
        },
        /** Whether a person had chosen the model this draft was entered on since the prompt before, also the one it already was. */
        takeMark(entered: typeof mark, draftID: string) {
          if (!entered || entered.taken !== undefined) return false
          entered.taken = draftID
          return true
        },
        /** The draft was not sent after all, and the next prompt takes its mark, unless a model was chosen since. */
        returnMark(draftID: string | undefined) {
          if (mark && mark.taken === draftID) mark = {}
        },
        set(model: { providerID: string; modelID: string }, options?: { recent?: boolean; picked?: boolean }) {
          batch(() => {
            if (!isModelValid(model)) {
              toast.show({
                message: `Model ${model.providerID}/${model.modelID} is not valid`,
                variant: "warning",
                duration: 3000,
              })
              return
            }
            const a = agent.current()
            if (!a) return
            setModel(a.name, model)
            if (options?.picked) mark = {}
            if (options?.recent) {
              setModelStore("recent", recentsWith(model))
              save()
            }
          })
        },
        toggleFavorite(model: { providerID: string; modelID: string }) {
          batch(() => {
            if (!isModelValid(model)) {
              toast.show({
                message: `Model ${model.providerID}/${model.modelID} is not valid`,
                variant: "warning",
                duration: 3000,
              })
              return
            }
            const exists = modelStore.favorite.some(
              (x) => x.providerID === model.providerID && x.modelID === model.modelID,
            )
            const next = exists
              ? modelStore.favorite.filter((x) => x.providerID !== model.providerID || x.modelID !== model.modelID)
              : [model, ...modelStore.favorite]
            setModelStore(
              "favorite",
              next.map((x) => ({ providerID: x.providerID, modelID: x.modelID })),
            )
            save()
          })
        },
        variant: {
          /** The variant last chosen for this model, on any screen, "default" included. */
          selected() {
            const m = currentModel()
            if (!m) return undefined
            const key = `${m.providerID}/${m.modelID}`
            return modelStore.variant[key]
          },
          /** The named variant picked here. */
          current() {
            const m = currentModel()
            const v = m && pickedVariant(agent.current()?.name, m)
            return v !== undefined && this.list().includes(v) ? v : undefined
          },
          /**
           * What a prompt is sent with. The engine applies the agent's own variant to a prompt without one, so the model's
           * default is named where somebody picked it, and only there.
           */
          submitted() {
            const m = currentModel()
            if (!m || this.list().length === 0) return undefined
            return this.current() ?? (pickedVariant(agent.current()?.name, m) === "default" ? "default" : undefined)
          },
          /**
           * The variant a prompt from here runs at, for display: the picked one, "default" included, else what the engine
           * applies to a prompt that names none, the agent's own when it is pinned to this model or "default". Undefined
           * for a model without variants, and until the saved picks are read.
           */
          shown() {
            const m = currentModel()
            const variants = this.list()
            if (!m || !modelStore.ready || variants.length === 0) return undefined
            const picked = this.current()
            if (picked) return { name: picked, picked: true }
            const a = agent.current()
            const own = a?.model && sameModel(a.model, m) && this.submitted() !== "default" ? a.variant : undefined
            return { name: own && variants.includes(own) ? own : "default", picked: false }
          },
          list() {
            const m = currentModel()
            if (!m) return []
            return variantsOf(m)
          },
          /**
           * A named variant, "default" for the model's default, or undefined to leave it to the engine, which applies the
           * agent's own. It is remembered for the model unless `remember` is false.
           */
          set(value: string | undefined, options?: { remember?: boolean }) {
            const m = currentModel()
            const name = agent.current()?.name
            if (!m || name === undefined) return
            batch(() => {
              setPicks("of", picks.screen, "on", name, { model: plain(m), variant: value ?? null })
              if (options?.remember === false) return
              setModelStore("variant", `${m.providerID}/${m.modelID}`, value ?? "default")
              save()
            })
          },
          cycle() {
            const variants = this.list()
            if (variants.length === 0) return
            const current = this.current()
            if (!current) {
              this.set(variants[0])
              return
            }
            const index = variants.indexOf(current)
            if (index === -1 || index === variants.length - 1) {
              this.set("default")
              return
            }
            this.set(variants[index + 1])
          },
        },
      }
    }

    const model = createModel()

    function createSession() {
      const [sessionStore, setSessionStore] = createStore<{
        ready: boolean
        pinned: string[]
      }>({
        ready: false,
        pinned: [],
      })

      const filePath = path.join(paths.state, "session.json")
      const state = {
        pending: false,
      }

      function save() {
        if (!sessionStore.ready) {
          state.pending = true
          return
        }
        state.pending = false
        void writeJsonAtomic(filePath, {
          pinned: sessionStore.pinned,
        }).catch((error) => console.error("Failed to write session pins", { error }))
      }

      readJson<unknown>(filePath)
        .then((x) => {
          if (!x || typeof x !== "object") return
          const pinned = (x as Record<string, unknown>).pinned
          if (Array.isArray(pinned))
            setSessionStore(
              "pinned",
              pinned.filter((item): item is string => typeof item === "string"),
            )
        })
        .catch(() => {})
        .finally(() => {
          setSessionStore("ready", true)
          if (state.pending) save()
        })

      const slots = createMemo(() => {
        const existing = new Set(sync.data.session.filter((x) => x.parentID === undefined).map((x) => x.id))
        return sessionStore.pinned.filter((id) => existing.has(id)).slice(0, 9)
      })

      function prune(sessionID: string) {
        batch(() => {
          if (sessionStore.pinned.includes(sessionID)) {
            setSessionStore(
              "pinned",
              sessionStore.pinned.filter((x) => x !== sessionID),
            )
          }
          save()
        })
      }

      event.on("session.deleted", (evt) => {
        prune(evt.properties.info.id)
      })

      return {
        get ready() {
          return sessionStore.ready
        },
        pinned() {
          return sessionStore.pinned
        },
        slots,
        isPinned(sessionID: string) {
          return sessionStore.pinned.includes(sessionID)
        },
        togglePin(sessionID: string) {
          batch(() => {
            const exists = sessionStore.pinned.includes(sessionID)
            const next = exists
              ? sessionStore.pinned.filter((x) => x !== sessionID)
              : [...sessionStore.pinned, sessionID]
            setSessionStore("pinned", next)
            save()
          })
        },
        quickSwitch(slot: number) {
          const target = slots()[slot - 1]
          if (!target) return
          if (route.data.type === "session" && route.data.sessionID === target) return
          route.navigate({ type: "session", sessionID: target })
        },
      }
    }

    const session = createSession()

    const [mcpPending, setMcpPending] = createSignal<string>()
    const mcp = {
      isEnabled(name: string) {
        const status = sync.data.mcp[name]
        return status?.status === "connected"
      },
      // The MCP being toggled; a toggle while one is in progress is ignored.
      pending: mcpPending,
      async toggle(name: string) {
        if (mcpPending() !== undefined) return
        setMcpPending(name)
        try {
          const status = sync.data.mcp[name]
          if (status?.status === "connected") {
            // Disable: disconnect the MCP
            await sdk.client.mcp.disconnect({ name })
          } else {
            // Enable/Retry: connect the MCP (handles disabled, failed, and other states)
            await sdk.client.mcp.connect({ name })
          }
          const next = await sdk.client.mcp.status()
          if (next.data) sync.set("mcp", next.data)
          else console.error("Failed to refresh MCP status: no data returned")
        } catch (error) {
          console.error("Failed to toggle MCP:", error)
        } finally {
          setMcpPending(undefined)
        }
      },
    }

    createEffect(() => {
      const value = agent.current()
      if (!value?.model) return
      if (isModelValid(value.model)) return
      toast.show({
        variant: "warning",
        message: `Agent ${value.name}'s configured model ${value.model.providerID}/${value.model.modelID} is not valid`,
        duration: 3000,
      })
    })

    // Kept here because a permission or question takes the prompt away for a while, and because each session keeps its
    // pick while another one is open.
    const known = new Map<string, Adopted>()
    function adopted(sessionID: string = picks.screen): Adopted {
      const found = known.get(sessionID)
      if (found) return found
      const created: Adopted = {}
      known.set(sessionID, created)
      return created
    }

    // The agent, model and variant as they were set. What they resolve to also changes when the server's list does,
    // and nobody picks anything then.
    function chosen() {
      const name = agent.chosen()
      const set = model.chosen(name)
      return pickKey(name, set.model, set.variant)
    }

    const written = () => JSON.stringify(unwrap(screen()))
    /** Whether the screen's pick was made there by hand and not sent yet. */
    /** Whether agents, models and what model.json remembers are there; `sync.ready` says so early with OPENCODE_FAST_BOOT. */
    const loaded = () => sync.status !== "loading" && model.ready
    const unsent = (item: Adopted) => (item.pick === undefined ? written() !== item.opened : chosen() !== item.pick)
    /** Whether the pick of a session on screen is another one than it was last followed, sent on or opened with. */
    const byHand = (item: Adopted) => {
      const before = item.pick ?? item.first
      return before === undefined ? written() !== item.opened : chosen() !== before
    }
    adopted(HOME).opened = written()
    // What loads after a screen has opened can change the agent, model and variant shown there. Nobody picked those.
    createEffect(() => {
      if (!loaded()) return
      untrack(() => {
        const item = adopted()
        if (item.first === undefined && written() === item.opened) item.first = chosen()
      })
    })

    function forget(id: string) {
      known.delete(id)
      setPicks("of", id, undefined)
    }

    /**
     * Makes a session's pick, or home's, the one on screen. A screen without one goes on with the agent and model of the
     * one before, but not with a Default picked there. Home keeps only an unsent pick; without one it goes on with what
     * the last session was on.
     */
    function enter(sessionID: string | undefined) {
      const next = sessionID ?? HOME
      const last = picks.screen
      if (next === last) return
      const left = adopted(last)
      left.unsent = unsent(left)
      const fresh = !picks.of[next]
      batch(() => {
        if (fresh) {
          const name = agent.current()?.name
          const own = name === undefined ? undefined : screen().on[name]
          setPicks("of", next, {
            agent: screen().agent,
            on:
              name !== undefined && own
                ? { [name]: { model: plain(own.model), variant: own.variant === "default" ? null : own.variant } }
                : {},
          })
        }
        // An agent picked by hand shows the model last picked for it anywhere. Left unsent, it keeps the one it showed.
        const shown = left.unsent && model.ready ? capture() : undefined
        if (shown && !screen().on[shown.agent])
          setPicks("of", last, "on", shown.agent, { model: shown.model, variant: shown.variant ?? null })
        setPicks("screen", next)
        if (left.deleted || (last === HOME && !left.unsent)) forget(last)
      })
      const item = adopted(next)
      if (fresh) {
        item.opened = written()
        if (loaded()) item.first = chosen()
      }
      // The one opened last stands last, so the ones not opened for longest are dropped first.
      known.delete(next)
      known.set(next, item)
      const idle = [...known].filter(([id, other]) => id !== next && id !== HOME && !other.unsent)
      for (const [id] of idle.slice(0, Math.max(0, idle.length - MAX_IDLE_PICKS))) forget(id)
    }

    event.on("session.deleted", (evt) => {
      const id = evt.properties.info.id
      if (id !== picks.screen) return forget(id)
      adopted(id).deleted = true
    })

    /** A copy of the pick, taken when a prompt is sent or its screen is left: nothing picked later changes it. */
    function capture() {
      const name = agent.current()?.name
      const current = model.current()
      if (name === undefined || !current) return
      return { agent: name, model: plain(current), variant: model.variant.submitted(), chosen: chosen(), screen: written(), mark: model.mark, follows: adopted().follows }
    }

    /** The pick on screen is what the session chose, and a pick made by hand is told from that. */
    function followed(item: Adopted) {
      item.pick = chosen()
      item.follows = (item.follows ?? 0) + 1
    }

    /** A prompt goes out on the pick, which is the session's choice from then on, unless one was followed since its Enter. */
    function sending(sessionID: string, sent: NonNullable<ReturnType<typeof capture>>, draftID: string) {
      const item = adopted(sessionID)
      const as = sent.chosen
      if (item.follows !== sent.follows) return
      item.sent = [...(item.sent ?? []).slice(1 - MAX_SENT), { draftID, as, pick: item.pick, missed: item.missed, follows: item.follows }]
      item.pick = as
      item.missed = undefined
    }

    /** The session a prompt from home starts gets the pick it was sent on, whatever is on screen by then. */
    function start(sessionID: string, sent: NonNullable<ReturnType<typeof capture>>, draftID: string) {
      const as = pickKey(sent.agent, sent.model, sent.variant)
      setPicks("of", sessionID, {
        agent: sent.agent,
        on: { [sent.agent]: { model: plain(sent.model), variant: sent.variant ?? null } },
      })
      known.set(sessionID, { known: true, loaded: true, pick: as, sent: [{ draftID, as }] })
      // Sent, home's pick is not kept for the next visit, unless it was changed since.
      adopted(HOME).opened = sent.screen
    }

    /** A prompt that was not sent after all: a pick made by hand holds again, unless a change was followed since. */
    function unsend(draftID: string | undefined) {
      model.returnMark(draftID)
      for (const item of known.values()) {
        const index = item.sent?.findIndex((sent) => sent.draftID === draftID) ?? -1
        const sent = item.sent?.[index]
        if (!sent) continue
        // Sent on since, the pick is the next prompt's to give back, should that one be refused too.
        const next = item.sent?.[index + 1]
        item.sent = item.sent?.flatMap((other) =>
          other === sent ? [] : other === next && next.pick === sent.as ? [{ ...next, pick: sent.pick, missed: next.missed ?? sent.missed }] : [other],
        )
        if (next || sent.follows !== item.follows) continue
        Object.assign(item, { pick: sent.pick, missed: item.missed ?? sent.missed, unsent: sent.pick !== sent.as })
      }
    }

    const result = {
      model,
      agent,
      adopted,
      followed,
      loaded,
      chosen,
      byHand,
      sending,
      enter,
      capture,
      start,
      unsend,
      mcp,
      session,
      permission,
    }
    return result
  },
})
