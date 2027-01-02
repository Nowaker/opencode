import type {
  Message,
  Agent,
  Provider,
  Session,
  Part,
  Config,
  Todo,
  Command,
  PermissionRequest,
  QuestionRequest,
  LspStatus,
  McpStatus,
  McpResource,
  FormatterStatus,
  SessionStatus,
  ProviderListResponse,
  ProviderAuthMethod,
  VcsInfo,
  SnapshotFileDiff,
  ConsoleState,
} from "@opencode-ai/sdk/v2"
import { createStore, produce, reconcile } from "solid-js/store"
import { useProject } from "./project"
import { useEvent } from "./event"
import { useSDK } from "./sdk"
import { useTuiStartup } from "./runtime"
import { createSimpleContext } from "./helper"
import { useExit } from "./exit"
import { useArgs } from "./args"
import { batch, createSignal, onCleanup, onMount } from "solid-js"
import path from "path"
import { useKV } from "./kv"
import { usePermission } from "./permission"
import { TuiConfig, useTuiConfig } from "../config"
import { errorMessage } from "../util/error"
import { createOnDemand } from "../util/on-demand"
import { storedPause } from "../prompt/stored-pause"
import { createHistoryResidency, settledHistory, settledPart } from "./history-residency"

const emptyConsoleState: ConsoleState = {
  consoleManagedProviders: [],
  switchableOrgCount: 0,
}

export const HIDDEN_PAGE_SIZES = [50, 100] as const

// Messages a session keeps unloaded. The loaded list is `head` messages (the
// first prompt, plus any loaded right after it), a gap of `count` hidden
// messages, then the newest messages, at most `limit` of them.
export type HiddenMessages = {
  head: number
  count: number
  limit: number
  loading?: HiddenLoad
}
export type HiddenEdge = "above" | "below" | "all"
export type HiddenLoad = { edge: HiddenEdge; size?: number }

function findPosition<T>(items: T[], compare: (item: T) => number) {
  let left = 0
  let right = items.length - 1
  while (left <= right) {
    const middle = Math.floor((left + right) / 2)
    const order = compare(items[middle])
    if (order === 0) return { found: true, index: middle }
    if (order < 0) left = middle + 1
    else right = middle - 1
  }
  return { found: false, index: left }
}

function search<T>(items: T[], target: string, key: (item: T) => string) {
  return findPosition(items, (item) => {
    const value = key(item)
    return value < target ? -1 : value > target ? 1 : 0
  })
}

type MessagePosition = Pick<Message, "time" | "id">
export function compareMessage(a: MessagePosition, b: MessagePosition) {
  return a.time.created - b.time.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

export function isPromptText(part: Part, id: string) {
  return part.id === id && part.type === "text" && !part.synthetic && part.text.length > 0
}

export const {
  context: SyncContext,
  use: useSync,
  provider: SyncProvider,
} = createSimpleContext({
  name: "Sync",
  init: () => {
    const startup = useTuiStartup()
    const kv = useKV()
    const permission = usePermission()
    const [store, setStore] = createStore<{
      status: "loading" | "partial" | "complete"
      provider: Provider[]
      provider_default: Record<string, string>
      provider_next: ProviderListResponse
      console_state: ConsoleState
      capabilities: {
        experimentalBackgroundSubagents: boolean
      }
      provider_auth: Record<string, ProviderAuthMethod[]>
      agent: Agent[]
      command: Command[]
      /** "failed": the server did not answer with its commands, so an empty `command` does not mean it has none. */
      command_status: "loading" | "ready" | "failed"
      permission: {
        [sessionID: string]: PermissionRequest[]
      }
      question: {
        [sessionID: string]: QuestionRequest[]
      }
      config: Config
      session: Session[]
      session_status: {
        [sessionID: string]: SessionStatus
      }
      session_diff: {
        [sessionID: string]: SnapshotFileDiff[]
      }
      todo: {
        [sessionID: string]: Todo[]
      }
      message: {
        [sessionID: string]: Message[]
      }
      part: {
        [messageID: string]: Part[]
      }
      hidden: {
        [sessionID: string]: HiddenMessages
      }
      // Why the last history read of a session failed; cleared by the next one that succeeds.
      history_error: {
        [sessionID: string]: string
      }
      lsp: LspStatus[]
      mcp: {
        [key: string]: McpStatus
      }
      mcp_resource: {
        [key: string]: McpResource
      }
      formatter: FormatterStatus[]
      vcs: VcsInfo | undefined
    }>({
      provider_next: {
        all: [],
        default: {},
        connected: [],
      },
      console_state: emptyConsoleState,
      capabilities: {
        experimentalBackgroundSubagents: false,
      },
      provider_auth: {},
      config: {},
      status: "loading",
      agent: [],
      permission: {},
      question: {},
      command: [],
      command_status: "loading",
      provider: [],
      provider_default: {},
      session: [],
      session_status: {},
      session_diff: {},
      todo: {},
      message: {},
      part: {},
      hidden: {},
      history_error: {},
      lsp: [],
      mcp: {},
      mcp_resource: {},
      formatter: [],
      vcs: undefined,
    })

    const event = useEvent()
    const project = useProject()
    const sdk = useSDK()
    const config = useTuiConfig()
    const maxMessages = () => config.transcript?.max_messages ?? TuiConfig.TranscriptMaxMessagesDefault
    const keepFirstPrompt = () => config.transcript?.keep_first_prompt ?? true
    const hiddenOf = (sessionID: string): HiddenMessages =>
      store.hidden[sessionID] ?? { head: 0, count: 0, limit: maxMessages() }

    const fullSyncedSessions = new Set<string>()
    const hydrationRevision = startup.progress ? createSignal(0) : undefined
    const syncingSessions = new Map<string, { task: Promise<void>; settled: Promise<void>; current: () => boolean }>()
    type HydratingHistory = {
      messages: Set<string>
      parts: Set<string>
      moved: boolean
      sessionUpdated: boolean
      replacement?: Promise<void>
    }
    const hydratingSessions = new Map<string, HydratingHistory>()
    const pagingTextChanges = new Map<string, Set<string>>()
    const promptReads = new Set<{ sessionID: string; messageID: string; removed: boolean; parts: Set<string>; removedParts: Set<string> }>()
    const residency = config.transcript?.bound_offscreen_history === true
      ? createHistoryResidency({
          // Releasable only while the store shows a settled window: every part's message is loaded,
          // nothing is pending, and nothing is reading or writing it (those hold the session).
          releasable: (id, buckets, seen) => {
            const match = search(store.session, id, (session) => session.id)
            const session = match.found ? store.session[match.index] : undefined
            const route = session ? { directory: session.directory, workspace: session.workspaceID } : seen
            const status = store.session_status[id]
            if (!route || session?.time.compacting || status?.paused || (status && status.type !== "idle") ||
              store.permission[id]?.length || store.question[id]?.length || store.history_error[id] !== undefined) return
            const messages = store.message[id] ?? []
            if (!messages.length && !buckets.size) return
            const loaded = new Set(messages.map((message) => message.id))
            // Finished parts of a message the gap hides are updates to hidden history, not a turn still
            // arriving: they do not keep the session; releasing it drops them with the rest.
            for (const messageID of buckets)
              if (!loaded.has(messageID) && !(store.hidden[id]?.count && (store.part[messageID] ?? []).every(settledPart))) return
            if (!settledHistory(messages.map((info) => ({ info, parts: store.part[info.id] ?? [] })))) return
            return route
          },
          confirm: (route) => sdk.client.session.status(route, { signal: AbortSignal.timeout(5000) }).then((x) => x.data),
          drop: (id, buckets) => {
            fullSyncedSessions.delete(id)
            hydrationRevision?.[1]((value) => value + 1)
            setStore(
              produce((draft) => {
                delete draft.message[id]
                delete draft.hidden[id]
                for (const messageID of buckets) delete draft.part[messageID]
              }),
            )
          },
        })
      : undefined
    if (residency) onCleanup(residency.dispose)
    const touchMessage = (sessionID: string, messageID: string) => {
      hydratingSessions.get(sessionID)?.messages.add(messageID)
    }
    const touchPromptRead = (sessionID: string, messageID: string, partID: string) => {
      for (const read of promptReads)
        if (read.sessionID === sessionID && read.messageID === messageID) read.parts.add(partID)
    }
    const touchPart = (sessionID: string, messageID: string, partID: string) => {
      hydratingSessions.get(sessionID)?.parts.add(partID)
      touchPromptRead(sessionID, messageID, partID)
    }

    function upsertMessage(info: Message): "visible" | "paged-out" | "unplaced" {
      touchMessage(info.sessionID, info.id)
      const messages = store.message[info.sessionID]
      if (!messages) {
        setStore("message", info.sessionID, [info])
        return "visible"
      }
      const found = findPosition(messages, (message) => compareMessage(message, info))
      if (found.found) {
        setStore("message", info.sessionID, found.index, reconcile(info))
        return "visible"
      }
      const sessionID = info.sessionID
      // A prompt sent again with the same message ID is stored again with a new creation time, so it moves
      // instead of appearing twice.
      const stale = messages.findIndex((message) => message.id === info.id)
      if (stale !== -1)
        batch(() => {
          setStore(
            "message",
            sessionID,
            produce((draft) => {
              draft.splice(stale, 1)
            }),
          )
          const gap = store.hidden[sessionID]
          if (gap && stale < gap.head) setStore("hidden", sessionID, "head", gap.head - 1)
        })
      const result = stale === -1 ? found : findPosition(store.message[sessionID], (message) => compareMessage(message, info))
      const hidden = hiddenOf(sessionID)
      // An update to a message inside the gap must not pull it back into view.
      if (hidden.count > 0 && result.index === hidden.head) {
        // Without a recent row bounding the gap, this may be a new message rather than hidden history.
        return store.message[sessionID][hidden.head] ? "paged-out" : "unplaced"
      }
      setStore(
        "message",
        sessionID,
        produce((draft) => {
          draft.splice(result.index, 0, info)
        }),
      )
      const updated = store.message[sessionID]
      const head =
        hidden.count === 0 && hidden.head === 0 && keepFirstPrompt() && updated[0]?.role === "user" ? 1 : hidden.head
      if (updated.length - head > hidden.limit) {
        const oldest = updated[head]
        batch(() => {
          setStore(
            "message",
            sessionID,
            produce((draft) => {
              draft.splice(head, 1)
            }),
          )
          setStore(
            "part",
            produce((draft) => {
              delete draft[oldest.id]
              residency?.entry(sessionID).buckets.delete(oldest.id)
            }),
          )
          setStore("hidden", sessionID, { head, count: hidden.count + 1, limit: hidden.limit })
        })
        if (oldest.id === info.id) return "paged-out"
      }
      return "visible"
    }

    function upsertPart(part: Part) {
      residency?.entry(part.sessionID).buckets.add(part.messageID)
      const parts = store.part[part.messageID]
      if (!parts) {
        setStore("part", part.messageID, [part])
        return
      }
      const result = search(parts, part.id, (item) => item.id)
      if (result.found) {
        setStore("part", part.messageID, result.index, reconcile(part))
        return
      }
      setStore(
        "part",
        part.messageID,
        produce((draft) => {
          draft.splice(result.index, 0, part)
        }),
      )
    }

    function sessionListQuery(): { scope?: "project"; path?: string } {
      if (!kv.get("session_directory_filter_enabled", true)) return { scope: "project" }
      if (!project.data.instance.path.worktree || !project.data.instance.path.directory) return { scope: "project" }
      return {
        path: path
          .relative(path.resolve(project.data.instance.path.worktree), project.data.instance.path.directory)
          .replaceAll("\\", "/"),
      }
    }

    function listSessions() {
      return sdk.client.session
        .list({ start: Date.now() - 30 * 24 * 60 * 60 * 1000, ...sessionListQuery() })
        .then((x) => (x.data ?? []).toSorted((a, b) => a.id.localeCompare(b.id)))
    }

    let resyncQueued = false
    let reconnectQueued = false
    const resyncHistory = (reconnect: boolean) => {
      reconnectQueued ||= reconnect
      if (resyncQueued) return
      resyncQueued = true
      queueMicrotask(() => {
        resyncQueued = false
        const replace = reconnectQueued
        reconnectQueued = false
        const sessions = new Set([
          ...syncingSessions.keys(),
          ...(residency?.held() ?? []),
        ])
        for (const sessionID of sessions) {
          const previous = syncingSessions.get(sessionID)
          const tracker = hydratingSessions.get(sessionID)
          // Disposal bursts share one follow-up behind the active request.
          if (previous?.current() || (!replace && tracker?.replacement)) continue
          const start = () => {
            if (syncingSessions.get(sessionID) === previous) syncingSessions.delete(sessionID)
            return result.session.sync(sessionID)
          }
          // Wait for the request, not the caller: an ordinary caller may itself await this replacement.
          // Reconnect replaces the request immediately because the lost connection may never answer.
          const read: Promise<void> = previous && !replace ? previous.settled.then(() => {
            if (tracker?.replacement !== read) return tracker?.replacement
            return start()
          }) : start()
          if (previous && tracker) tracker.replacement = read
          void read.catch((error: unknown) =>
            console.error("tui history reread failed", { sessionID, error: errorMessage(error) }),
          )
        }
      })
    }
    // Writes a reread must not undo: an event, or an optimistic revert, that lands while the read runs.
    const todoWrites = new Map<string, number>()
    const diffWrites = new Map<string, number>()
    const bump = (writes: Map<string, number>, sessionID: string) => writes.set(sessionID, (writes.get(sessionID) ?? 0) + 1)
    const sessionSnapshot = (sessionID: string) => {
      const match = search(store.session, sessionID, (session) => session.id)
      return match.found ? JSON.stringify(store.session[match.index]) : undefined
    }
    const invalidateMovedHistory = (sessionID: string) => {
      residency?.move(sessionID)
      fullSyncedSessions.delete(sessionID)
      const hydration = hydratingSessions.get(sessionID)
      if (hydration) hydration.moved = true
    }
    let connected = false
    let historyEpoch = 0
    let statusRevision = 0
    let bootstrapStatusRequest = 0
    event.subscribe((event, { directory, workspace }) => {
      switch (event.type) {
        case "server.connected":
          if (connected) {
            historyEpoch++
            residency?.invalidate()
            fullSyncedSessions.clear()
            resyncHistory(true)
          }
          connected = true
          break
        case "server.instance.disposed":
          historyEpoch++
          residency?.invalidate()
          fullSyncedSessions.clear()
          resyncHistory(false)
          void bootstrap()
          break
        case "permission.replied": {
          residency?.sweep(event.properties.sessionID)
          const requests = store.permission[event.properties.sessionID]
          if (!requests) break
          const match = search(requests, event.properties.requestID, (r) => r.id)
          if (!match.found) break
          setStore(
            "permission",
            event.properties.sessionID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          break
        }

        case "permission.asked": {
          const request = event.properties
          residency?.status(request.sessionID)
          if (permission.mode === "auto") {
            void sdk.client.permission.reply({
              requestID: request.id,
              reply: "once",
              directory,
              workspace,
            })
            break
          }
          const requests = store.permission[request.sessionID]
          if (!requests) {
            setStore("permission", request.sessionID, [request])
            break
          }
          const match = search(requests, request.id, (r) => r.id)
          if (match.found) {
            setStore("permission", request.sessionID, match.index, reconcile(request))
            break
          }
          setStore(
            "permission",
            request.sessionID,
            produce((draft) => {
              draft.splice(match.index, 0, request)
            }),
          )
          break
        }

        case "question.replied":
        case "question.rejected": {
          residency?.sweep(event.properties.sessionID)
          const requests = store.question[event.properties.sessionID]
          if (!requests) break
          const match = search(requests, event.properties.requestID, (r) => r.id)
          if (!match.found) break
          setStore(
            "question",
            event.properties.sessionID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          break
        }

        case "question.asked": {
          const request = event.properties
          residency?.status(request.sessionID)
          const requests = store.question[request.sessionID]
          if (!requests) {
            setStore("question", request.sessionID, [request])
            break
          }
          const match = search(requests, request.id, (r) => r.id)
          if (match.found) {
            setStore("question", request.sessionID, match.index, reconcile(request))
            break
          }
          setStore(
            "question",
            request.sessionID,
            produce((draft) => {
              draft.splice(match.index, 0, request)
            }),
          )
          break
        }

        case "todo.updated":
          bump(todoWrites, event.properties.sessionID)
          setStore("todo", event.properties.sessionID, event.properties.todos)
          break

        case "session.diff":
          bump(diffWrites, event.properties.sessionID)
          setStore("session_diff", event.properties.sessionID, event.properties.diff)
          break

        case "session.deleted": {
          for (const read of promptReads)
            if (read.sessionID === event.properties.info.id) read.removed = true
          residency?.delete(event.properties.info.id)
          todoWrites.delete(event.properties.info.id)
          diffWrites.delete(event.properties.info.id)
          const result = search(store.session, event.properties.info.id, (s) => s.id)
          if (result.found) {
            setStore(
              "session",
              produce((draft) => {
                draft.splice(result.index, 1)
              }),
            )
          }
          break
        }
        case "session.updated": {
          const tracker = hydratingSessions.get(event.properties.info.id)
          if (tracker) tracker.sessionUpdated = true
          residency?.sweep(event.properties.info.id)
          const result = search(store.session, event.properties.info.id, (s) => s.id)
          if (result.found) {
            const previous = store.session[result.index]
            if (previous.directory !== event.properties.info.directory || previous.workspaceID !== event.properties.info.workspaceID)
              invalidateMovedHistory(previous.id)
            setStore("session", result.index, reconcile(event.properties.info))
            break
          }
          setStore(
            "session",
            produce((draft) => {
              draft.splice(result.index, 0, event.properties.info)
            }),
          )
          break
        }

        case "session.next.moved": {
          invalidateMovedHistory(event.properties.sessionID)
          const result = search(store.session, event.properties.sessionID, (s) => s.id)
          if (!result.found) break
          setStore(
            "session",
            result.index,
            produce((session) => {
              session.directory = event.properties.location.directory
              session.path = event.properties.subdirectory
              session.workspaceID = event.properties.location.workspaceID
              session.time.updated = event.properties.timestamp
            }),
          )
          break
        }

        case "session.status": {
          if (residency) statusRevision++
          residency?.status(event.properties.sessionID)
          // reconcile: a plain set merges objects, so a status without `paused` would keep the previous pause.
          setStore("session_status", event.properties.sessionID, reconcile(event.properties.status))
          if (event.properties.status.type === "idle" && !event.properties.status.paused)
            residency?.sweep(event.properties.sessionID)
          break
        }

        case "message.updated": {
          residency?.changed(event.properties.info.sessionID, { directory, workspace })
          upsertMessage(event.properties.info)
          // The engine can report idle before the final message update; that update sweeps instead.
          if (event.properties.info.role === "assistant" && event.properties.info.time.completed !== undefined)
            residency?.sweep(event.properties.info.sessionID)
          break
        }
        case "message.removed": {
          residency?.changed(event.properties.sessionID, { directory, workspace })
          touchMessage(event.properties.sessionID, event.properties.messageID)
          for (const read of promptReads)
            if (read.sessionID === event.properties.sessionID && read.messageID === event.properties.messageID)
              read.removed = true
          if (residency) {
            residency.entry(event.properties.sessionID).buckets.delete(event.properties.messageID)
            setStore("part", produce((draft) => { delete draft[event.properties.messageID] }))
          }
          const messages = store.message[event.properties.sessionID]
          const index = messages?.findIndex((message) => message.id === event.properties.messageID) ?? -1
          const hidden = store.hidden[event.properties.sessionID]
          if (index !== -1) {
            batch(() => {
              setStore(
                "message",
                event.properties.sessionID,
                produce((draft) => {
                  draft.splice(index, 1)
                }),
              )
              if (hidden && index < hidden.head) setStore("hidden", event.properties.sessionID, "head", hidden.head - 1)
            })
            break
          }
          if (hidden && hidden.count > 0) {
            const count = hidden.count - 1
            setStore("hidden", event.properties.sessionID, { head: count > 0 ? hidden.head : 0, count })
          }
          break
        }
        case "message.part.updated": {
          const part = event.properties.part
          residency?.changed(part.sessionID, { directory, workspace })
          touchPart(part.sessionID, part.messageID, part.id)
          if (part.type === "text" || part.type === "reasoning") pagingTextChanges.get(part.sessionID)?.add(part.id)
          upsertPart(part)
          break
        }

        case "message.part.delta": {
          residency?.changed(event.properties.sessionID, { directory, workspace })
          touchPromptRead(event.properties.sessionID, event.properties.messageID, event.properties.partID)
          const parts = store.part[event.properties.messageID]
          if (!parts) break
          const result = search(parts, event.properties.partID, (part) => part.id)
          if (!result.found) break
          hydratingSessions.get(event.properties.sessionID)?.parts.add(event.properties.partID)
          const part = parts[result.index]
          if (event.properties.field === "text" && (part.type === "text" || part.type === "reasoning"))
            pagingTextChanges.get(event.properties.sessionID)?.add(part.id)
          setStore(
            "part",
            event.properties.messageID,
            produce((draft) => {
              const part = draft[result.index]
              const field = event.properties.field as keyof typeof part
              const existing = part[field] as string | undefined
              ;(part[field] as string) = (existing ?? "") + event.properties.delta
            }),
          )
          break
        }

        case "message.part.removed": {
          residency?.changed(event.properties.sessionID, { directory, workspace })
          touchPart(event.properties.sessionID, event.properties.messageID, event.properties.partID)
          for (const read of promptReads)
            if (read.sessionID === event.properties.sessionID && read.messageID === event.properties.messageID)
              read.removedParts.add(event.properties.partID)
          const parts = store.part[event.properties.messageID]
          if (!parts) break
          const result = search(parts, event.properties.partID, (part) => part.id)
          if (result.found) {
            setStore(
              "part",
              event.properties.messageID,
              produce((draft) => {
                draft.splice(result.index, 1)
              }),
            )
          }
          break
        }

        case "lsp.updated": {
          const workspace = project.workspace.current()
          void sdk.client.lsp.status({ workspace }).then((x) => setStore("lsp", x.data ?? []))
          break
        }

        case "vcs.branch.updated": {
          if (workspace === project.workspace.current()) {
            setStore("vcs", { branch: event.properties.branch })
          }
          break
        }
      }
    })

    const exit = useExit()
    const args = useArgs()

    // Only the latest request counts. A failed one keeps the list already loaded for the same workspace.
    const commandReads = { latest: 0, loaded: undefined as { workspace: string | undefined } | undefined }
    async function loadCommands(workspace = project.workspace.current()) {
      const read = ++commandReads.latest
      setStore("command_status", "loading")
      const commands = await sdk.client.command.list({ workspace }).then((x) => x.data, () => undefined)
      if (read !== commandReads.latest) return
      const known = !!commands || (commandReads.loaded !== undefined && commandReads.loaded.workspace === workspace)
      commandReads.loaded = known ? { workspace } : undefined
      batch(() => {
        if (commands || !known) setStore("command", reconcile(commands ?? []))
        setStore("command_status", known ? "ready" : "failed")
      })
    }

    // Every known provider and model (megabytes) and how to sign in to each; only the connect dialog reads them.
    const providers = createOnDemand(async () => {
      const workspace = project.workspace.current()
      // Both are awaited before either is shown: a provider without its sign-in methods offers only an API key.
      const [list, auth] = await Promise.allSettled([
        sdk.client.provider.list({ workspace }, { throwOnError: true }),
        sdk.client.provider.auth({ workspace }, { throwOnError: true }),
      ])
      batch(() => {
        if (list.status === "fulfilled") setStore("provider_next", reconcile(list.value.data))
        if (auth.status === "fulfilled") setStore("provider_auth", reconcile(auth.value.data))
      })
      if (list.status === "rejected") throw list.reason
      if (auth.status === "rejected") throw auth.reason
    })

    async function bootstrap(input: { fatal?: boolean; initial?: boolean } = {}) {
      const finish = input.initial ? startup.progress?.start("Load terminal data") : undefined
      const fatal = input.fatal ?? true
      const workspace = project.workspace.current()
      const statusRequest = residency ? ++bootstrapStatusRequest : 0
      const projectPromise = project.sync()
      const sessionListPromise = projectPromise.then(() => listSessions())

      // blocking - include session.list when continuing a session
      const providersPromise = sdk.client.config.providers({ workspace }, { throwOnError: true })
      const capabilitiesPromise = sdk.client.experimental.capabilities
        .get({ workspace }, { throwOnError: true })
        .then((x) => x.data)
        .catch(() => undefined)
      const consoleStatePromise = sdk.client.experimental.console
        .get({ workspace }, { throwOnError: true })
        .then((x) => x.data)
        .catch(() => emptyConsoleState)
      const agentsPromise = sdk.client.app.agents({ workspace }, { throwOnError: true })
      const configPromise = sdk.client.config.get({ workspace }, { throwOnError: true })
      await Promise.all([
        providersPromise,
        capabilitiesPromise,
        agentsPromise,
        configPromise,
        projectPromise,
        ...(args.continue ? [sessionListPromise] : []),
      ])
        .then(async () => {
          const providersResponse = providersPromise.then((x) => x.data!)
          const capabilitiesResponse = capabilitiesPromise
          const consoleStateResponse = consoleStatePromise
          const agentsResponse = agentsPromise.then((x) => x.data ?? [])
          const configResponse = configPromise.then((x) => x.data!)
          const sessionListResponse = args.continue ? sessionListPromise : undefined

          return Promise.all([
            providersResponse,
            capabilitiesResponse,
            consoleStateResponse,
            agentsResponse,
            configResponse,
            ...(sessionListResponse ? [sessionListResponse] : []),
          ]).then((responses) => {
            const providers = responses[0]
            const capabilities = responses[1]
            const consoleState = responses[2]
            const agents = responses[3]
            const config = responses[4]
            const sessions = responses[5]

            batch(() => {
              setStore("provider", reconcile(providers.providers))
              setStore("provider_default", reconcile(providers.default))
              setStore("capabilities", "experimentalBackgroundSubagents", capabilities?.backgroundSubagents === true)
              setStore("console_state", reconcile(consoleState))
              setStore("agent", reconcile(agents))
              setStore("config", reconcile(config))
              if (sessions !== undefined) setStore("session", reconcile(sessions))
            })
          })
        })
        .then(() => {
          if (store.status !== "complete") setStore("status", "partial")
          finish?.()
          void providers.changed().catch(() => {})
          const revision = statusRevision
          const epoch = residency?.epoch
          // non-blocking
          void Promise.all([
            ...(args.continue ? [] : [sessionListPromise.then((sessions) => setStore("session", reconcile(sessions)))]),
            consoleStatePromise.then((consoleState) => setStore("console_state", reconcile(consoleState))),
            loadCommands(workspace),
            sdk.client.lsp.status({ workspace }).then((x) => setStore("lsp", reconcile(x.data ?? []))),
            sdk.client.mcp.status({ workspace }).then((x) => setStore("mcp", reconcile(x.data ?? {}))),
            sdk.client.experimental.resource
              .list({ workspace })
              .then((x) => setStore("mcp_resource", reconcile(x.data ?? {}))),
            sdk.client.formatter.status({ workspace }).then((x) => setStore("formatter", reconcile(x.data ?? []))),
            sdk.client.session.status({ workspace }).then((x) => {
              if (residency && (
                statusRequest !== bootstrapStatusRequest || revision !== statusRevision || epoch !== residency.epoch ||
                workspace !== project.workspace.current() || !x.data
              )) return
              setStore("session_status", reconcile(x.data ?? {}))
            }),
            sdk.client.vcs.get({ workspace }).then((x) => setStore("vcs", reconcile(x.data))),
            project.workspace.sync(),
          ]).then(() => {
            setStore("status", "complete")
          })
        })
        .catch(async (e) => {
          finish?.("error")
          console.error("tui bootstrap failed", {
            error: e instanceof Error ? e.message : String(e),
            name: e instanceof Error ? e.name : undefined,
            stack: e instanceof Error ? e.stack : undefined,
          })
          if (fatal) {
            if (input.initial) startup.progress?.fail()
            exit(e)
          } else {
            throw e
          }
        })
    }

    onMount(() => {
      void bootstrap({ initial: true })
    })

    const result = {
      data: store,
      set: setStore,
      get status() {
        return store.status
      },
      get ready() {
        if (startup.skipInitialLoading) return true
        return store.status !== "loading"
      },
      get path() {
        return project.instance.path()
      },
      /** Fills `provider_next` and `provider_auth`. */
      providers: { load: providers.load, status: providers.status },
      session: {
        hydrated(sessionID: string) {
          hydrationRevision?.[0]()
          return fullSyncedSessions.has(sessionID) && store.history_error[sessionID] === undefined
        },
        hold(sessionID: string) {
          return residency?.hold(sessionID) ?? (() => {})
        },
        resident(sessionID: string) {
          return store.hidden[sessionID] !== undefined && result.session.hydrated(sessionID)
        },
        get(sessionID: string) {
          const match = search(store.session, sessionID, (s) => s.id)
          if (match.found) return store.session[match.index]
          return undefined
        },
        query() {
          return sessionListQuery()
        },
        async refresh() {
          const list = await listSessions()
          setStore("session", reconcile(list))
        },
        // What the engine reported for the session. The status list names only the pauses of its directory's project, and
        // the open session can belong to another one, so without a report its own stored pause counts.
        reported(sessionID: string): SessionStatus | undefined {
          const status = store.session_status[sessionID]
          if (status) return status
          const paused = storedPause(result.session.get(sessionID))
          return paused && { type: "idle", paused }
        },
        status(sessionID: string) {
          const session = result.session.get(sessionID)
          if (!session) return "idle"
          if (session.time.compacting) return "compacting"
          const messages = store.message[sessionID] ?? []
          const last = messages.at(-1)
          if (!last) return "idle"
          if (last.role === "user") return "working"
          return last.time.completed ? "idle" : "working"
        },
        async sync(sessionID: string, options?: { force?: boolean; wait: <T>(request: Promise<T>) => Promise<T> }): Promise<void> {
          if (!options?.force && result.session.hydrated(sessionID)) return
          const syncing = syncingSessions.get(sessionID)
          const replacement = hydratingSessions.get(sessionID)?.replacement
          if (!options?.force && syncing && replacement) return options?.wait(replacement) ?? replacement
          if (!options?.force && syncing?.current()) return options?.wait(syncing.task) ?? syncing.task
          const entry = residency?.entry(sessionID)
          const release = residency?.hold(sessionID)
          const residencyEpoch = residency?.epoch
          const epoch = historyEpoch
          const moved = entry?.moved
          const tracker: HydratingHistory = { messages: new Set<string>(), parts: new Set<string>(), moved: false, sessionUpdated: false }
          const current = () => !tracker.moved && epoch === historyEpoch && hydratingSessions.get(sessionID) === tracker && (!entry ||
            (residency?.current(sessionID, entry) === true && residencyEpoch === residency.epoch && moved === entry.moved))
          // A reconnect, disposal or move during the read makes its result stale; while the session's
          // history is still tracked, read it again instead of resolving with nothing applied.
          const retry = (): Promise<void> | undefined => {
            if (options?.force) throw new Error("Session changed during revert recovery")
            if (entry && !residency?.current(sessionID, entry)) return
            if (tracker.replacement) return options?.wait(tracker.replacement) ?? tracker.replacement
            return result.session.sync(sessionID, options)
          }
          const sessionBefore = sessionSnapshot(sessionID)
          const todoBefore = todoWrites.get(sessionID)
          const diffBefore = diffWrites.get(sessionID)
          hydratingSessions.set(sessionID, tracker)
          const headBefore = store.hidden[sessionID]?.head ?? 0
          const limit = Math.max(maxMessages(), store.hidden[sessionID]?.limit ?? 0)
          const firstLimit = Math.max(headBefore, keepFirstPrompt() ? 1 : 0)
          const widenedDuringRead = () => (store.hidden[sessionID]?.limit ?? 0) > limit ||
            (store.hidden[sessionID]?.head ?? 0) > firstLimit
          const task = (async (): Promise<"stale" | "widened" | void> => {
            const progress = startup.progress?.running() ? startup.progress : undefined
            const readSession = () => sdk.client.session.get({ sessionID }, { throwOnError: true })
            const readMessages = () => sdk.client.session.messages(limit === Infinity ? { sessionID } : { sessionID, limit })
            const readTodo = () => sdk.client.session.todo({ sessionID })
            const readDiff = () => sdk.client.session.diff({ sessionID })
            const reads = Promise.all([
              progress ? progress.track("Load session", readSession) : readSession(),
              progress ? progress.track("Load messages", readMessages, (result) => result.data !== undefined) : readMessages(),
              progress ? progress.track("Load todos", readTodo, (result) => result.data !== undefined) : readTodo(),
              progress ? progress.track("Load diff", readDiff, (result) => result.data !== undefined) : readDiff(),
            ])
            const [session, messages, todo, diff] = await (options?.wait(reads) ?? reads)
            if (!current()) return "stale"
            const history = messages.data
            const total = Number(messages.response?.headers.get("x-total-count") ?? Number.NaN)
            const cropped = history !== undefined && total > history.length
            const readFirst = () => sdk.client.session.messages({ sessionID, limit: firstLimit, order: "asc" })
            const firstRead = cropped && firstLimit > 0
              ? progress ? progress.track("Load first message", readFirst, (result) => result.data !== undefined) : readFirst()
              : undefined
            const first = firstRead && await (options?.wait(firstRead) ?? firstRead)
            const prefix = (first?.data ?? []).filter((message) =>
              (headBefore > 0 || message.info.role === "user") &&
              !history?.some((item) => item.info.id === message.info.id),
            )
            const loaded = [...prefix, ...(history ?? [])]
            if (!current()) return "stale"
            if (widenedDuringRead()) return options?.force ? "widened" : undefined
            if (options?.force && (session.data?.id !== sessionID || !history || (firstRead && !first?.data?.length)))
              throw new Error("Could not reread session history for revert recovery")
            const committed = progress?.start("Apply session history")
            if ((entry || headBefore > 0) && firstRead && !first?.data?.length) {
              setStore("history_error", sessionID, errorMessage(first?.error))
              committed?.("error")
              return
            }
            if (history && entry && session.data) fullSyncedSessions.add(sessionID)
            // Messages and parts are reconciled by ID, so a reread keeps every unchanged object and the
            // transcript keeps its rows (and their expanded output) instead of remounting them.
            const next: { messages?: Message[] } = {}
            const sessionKept = (options?.force && tracker.sessionUpdated) || sessionSnapshot(sessionID) !== sessionBefore
            const nextParts: [string, Part[]][] = []
            batch(() => {
              setStore(
                produce((draft) => {
                  const match = search(draft.session, sessionID, (s) => s.id)
                  if (match.found && (!sessionKept || (options?.force && tracker.sessionUpdated && session.data &&
                    session.data.time.updated > draft.session[match.index].time.updated)))
                    draft.session[match.index] = session.data!
                  if (match.found && sessionKept && options?.force && !tracker.sessionUpdated && session.data)
                    draft.session[match.index].revert = session.data.revert
                  if (!match.found) draft.session.splice(match.index, 0, session.data!)
                  if (todoWrites.get(sessionID) === todoBefore) draft.todo[sessionID] = todo.data ?? []
                  // The engine answers an empty list without a message ID, so it never replaces files
                  // the session already lists; only events change those.
                  const diffs = diff.data ?? []
                  if (draft.session_diff[sessionID] === undefined ||
                    (diffs.length > 0 && diffWrites.get(sessionID) === diffBefore)) draft.session_diff[sessionID] = diffs
                  // A failed read leaves the transcript as the live events drew it: drawing it as
                  // empty would show a session with history as one without.
                  if (!history) {
                    draft.history_error[sessionID] = errorMessage(messages.error)
                    return
                  }
                  delete draft.history_error[sessionID]
                  const currentMessages = draft.message[sessionID] ?? []
                  const infos = loaded.flatMap((message) => {
                    if (!tracker.messages.has(message.info.id)) return [message.info]
                    const current = currentMessages.find((item) => item.id === message.info.id)
                    return current ? [current] : []
                  })
                  infos.push(
                    ...currentMessages.filter(
                      (message) => tracker.messages.has(message.id) && !infos.some((item) => item.id === message.id),
                    ),
                  )
                  infos.sort(compareMessage)
                  const firstIDs = new Set(prefix.map((message) => message.info.id))
                  const head = infos.findIndex((message) => !firstIDs.has(message.id))
                  const prefixSize = head === -1 ? infos.length : head
                  const tail = infos.slice(prefixSize)
                  const removed = tail.slice(0, -limit)
                  const visible = [...infos.slice(0, prefixSize), ...tail.slice(-limit)]
                  const visibleIDs = new Set(visible.map((message) => message.id))
                  const servedIDs = new Set(loaded.map((message) => message.info.id))
                  const count = Number.isFinite(total)
                    ? Math.max(0, total - visible.filter((message) => servedIDs.has(message.id)).length)
                    : 0
                  draft.hidden[sessionID] = { head: count > 0 ? prefixSize : 0, count, limit: Math.max(limit, visible.length - (count > 0 ? prefixSize : 0)) }
                  for (const message of loaded) {
                    if (!visibleIDs.has(message.info.id)) {
                      delete draft.part[message.info.id]
                      entry?.buckets.delete(message.info.id)
                      continue
                    }
                    const currentParts = draft.part[message.info.id] ?? []
                    const parts = message.parts.flatMap((part) => {
                      const current = currentParts.find((item) => item.id === part.id)
                      if (tracker.parts.has(part.id)) return current ? [current] : []
                      if (
                        current &&
                        (part.type === "text" || part.type === "reasoning") &&
                        (current.type === "text" || current.type === "reasoning") &&
                        part.text.length === 0 &&
                        current.text.length > 0
                      ) {
                        return [current]
                      }
                      return [part]
                    })
                    parts.push(
                      ...currentParts.filter(
                        (part) => tracker.parts.has(part.id) && !parts.some((item) => item.id === part.id),
                      ),
                    )
                    nextParts.push([message.info.id, parts])
                    entry?.buckets.add(message.info.id)
                  }
                  for (const message of removed) {
                    delete draft.part[message.id]
                    entry?.buckets.delete(message.id)
                  }
                  // A message the store showed but the server no longer serves was removed while we missed it.
                  if (entry)
                    for (const message of currentMessages)
                      if (!visibleIDs.has(message.id) && !servedIDs.has(message.id)) {
                        delete draft.part[message.id]
                        entry.buckets.delete(message.id)
                      }
                  next.messages = visible
                }),
              )
              if (next.messages) setStore("message", sessionID, reconcile(next.messages))
              for (const [messageID, parts] of nextParts) setStore("part", messageID, reconcile(parts))
            })
            if (history) {
              if (!entry) fullSyncedSessions.add(sessionID)
              hydrationRevision?.[1]((value) => value + 1)
            }
            committed?.(history ? "ok" : "error")
          })()
          const guarded = task.catch((error: unknown) => {
            if (current() && !options?.force && widenedDuringRead()) return
            if (current()) throw error
            return "stale" as const
          }).then((outcome) => {
            if (outcome === "stale") return retry()
            if (outcome === "widened") return current() ? result.session.sync(sessionID, options) : retry()
          })
          const pending = guarded.finally(() => {
            if (hydratingSessions.get(sessionID) === tracker) {
              syncingSessions.delete(sessionID)
              hydratingSessions.delete(sessionID)
            }
            release?.()
          })
          syncingSessions.set(sessionID, { task: pending, settled: task.then(() => {}, () => {}), current })
          return pending
        },
        async readPrompt(input: { sessionID: string; messageID: string; textPartID: string }, pending: () => boolean) {
          const { sessionID, messageID, textPartID } = input
          const read = { sessionID, messageID, removed: false, parts: new Set<string>(), removedParts: new Set<string>() }
          const entry = residency?.entry(sessionID)
          const epoch = residency?.epoch
          const moved = entry?.moved
          const release = residency?.hold(sessionID)
          promptReads.add(read)
          try {
            const result = await sdk.client.session.message({ sessionID, messageID }, { signal: AbortSignal.timeout(5000) })
            if (read.removed || read.removedParts.has(textPartID) || !pending()) return { type: "superseded" } as const
            if (entry && (epoch !== residency?.epoch || moved !== entry.moved))
              return { type: "error", message: "Session route changed during prompt readback" } as const
            if (result.response?.status === 404) return { type: "missing" } as const
            const message = result.data
            if (!message) return { type: "error", message: errorMessage(result.error) } as const
            if (message.info.id !== messageID || message.info.sessionID !== sessionID || message.info.role !== "user")
              return { type: "error", message: "Prompt readback returned a different message" } as const
            const parts = message.parts.filter((part) => part.messageID === messageID && part.sessionID === sessionID)
            if (parts.some((part) => isPromptText(part, textPartID))) {
              const known = store.part[messageID] ?? []
              // An updated part already in sync wins; a touched part absent from sync cannot be restored by this GET.
              if (read.parts.has(textPartID) && !known.some((part) => isPromptText(part, textPartID)))
                return { type: "error", message: "Prompt changed during readback" } as const
              return batch(() => {
                residency?.changed(sessionID)
                const placement = store.message[sessionID]?.some((item) => item.id === messageID)
                  ? "visible" : upsertMessage(message.info)
                if (placement === "paged-out") return { type: "paged-out" } as const
                if (placement === "unplaced") return { type: "stored" } as const
                for (const part of parts) {
                  if (read.parts.has(part.id)) continue
                  if (known.some((item) => item.id === part.id && (part.id !== textPartID || isPromptText(item, textPartID))))
                    continue
                  hydratingSessions.get(sessionID)?.parts.add(part.id)
                  upsertPart(part)
                }
                return {
                  type: store.part[messageID]?.some((part) => isPromptText(part, textPartID)) ? "visible" : "stored",
                } as const
              })
            }
            return { type: "found", partIDs: parts.filter((part) => part.id !== textPartID).map((part) => part.id) } as const
          } catch (error) {
            return { type: "error", message: errorMessage(error) } as const
          } finally {
            promptReads.delete(read)
            release?.()
          }
        },
        hidden(sessionID: string) {
          return store.hidden[sessionID]
        },
        // Loads hidden messages into the gap: "above" the oldest ones, right after
        // the head; "below" the newest ones, right before the recent messages.
        async load(sessionID: string, edge: HiddenEdge, size: number = HIDDEN_PAGE_SIZES[0], signal?: AbortSignal) {
          const hidden = store.hidden[sessionID]
          if (!hidden || hidden.count === 0 || hidden.loading) return
          const entry = residency?.entry(sessionID)
          const epoch = residency?.epoch
          const historyReadEpoch = historyEpoch
          const moved = entry?.moved
          const release = residency?.hold(sessionID)
          try {
            const messages = store.message[sessionID] ?? []
            const before = messages[hidden.head]?.id
            const after = hidden.head > 0 ? messages[hidden.head - 1]?.id : undefined
            const changed = new Set<string>()
            pagingTextChanges.set(sessionID, changed)
            setStore("hidden", sessionID, "loading", edge === "all" ? { edge } : { edge, size })
            const query =
              edge === "all"
                ? { sessionID }
                : edge === "below"
                  ? { sessionID, limit: size, before }
                  : after
                    ? { sessionID, limit: size, after }
                    : { sessionID, limit: size, order: "asc" as const }
            const result = await sdk.client.session.messages(query, { signal, throwOnError: signal !== undefined }).finally(() => {
              if (pagingTextChanges.get(sessionID) === changed) pagingTextChanges.delete(sessionID)
              if (entry && residency && !residency.current(sessionID, entry)) return
              setStore("hidden", sessionID, "loading", undefined)
            })
            if (entry && residency && (
              !residency.current(sessionID, entry) || epoch !== residency.epoch || moved !== entry.moved
            )) return
            if (historyReadEpoch !== historyEpoch || !result.data) return
            const total = Number(result.response?.headers.get("x-total-count") ?? Number.NaN)
            setStore(
              produce((draft) => {
                delete draft.history_error[sessionID]
                const list = draft.message[sessionID] ?? []
                const known = new Set(list.map((message) => message.id))
                const fresh = result.data.filter((message) => !known.has(message.info.id))
                for (const message of fresh) {
                  list.splice(findPosition(list, (item) => compareMessage(item, message.info)).index, 0, message.info)
                  const live = draft.part[message.info.id]
                  draft.part[message.info.id] =
                    live && changed.size > 0
                      ? message.parts.map((part) => {
                          if (!changed.has(part.id) || (part.type !== "text" && part.type !== "reasoning")) return part
                          if (part.text !== "" || part.time?.start === undefined || part.time.end !== undefined) return part
                          const current = live.find((item) => item.id === part.id && item.type === part.type)
                          if (!current || (current.type !== "text" && current.type !== "reasoning")) return part
                          if (current.text === "" || current.time?.start !== part.time.start || current.time.end !== undefined)
                            return part
                          return { ...part, text: current.text }
                        })
                      : message.parts
                  entry?.buckets.add(message.info.id)
                }
                draft.message[sessionID] = list
                const current = draft.hidden[sessionID] ?? hidden
                const head = edge === "above" ? current.head + fresh.length : current.head
                const count =
                  edge === "all"
                    ? 0
                    : Number.isFinite(total)
                      ? Math.max(0, total - list.length)
                      : Math.max(0, current.count - fresh.length)
                draft.hidden[sessionID] = {
                  head: count > 0 ? head : 0,
                  count,
                  limit:
                    edge === "all"
                      ? Number.POSITIVE_INFINITY
                      : Math.max(current.limit, list.length - (count > 0 ? head : 0)),
                }
              }),
            )
          } finally {
            release?.()
          }
        },
      },
      bootstrap,
      loadCommands,
    }
    return result
  },
})
