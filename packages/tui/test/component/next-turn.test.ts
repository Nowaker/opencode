import { describe, expect, test } from "bun:test"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { createRoot } from "solid-js"
import {
  changedNextTurn,
  createNextTurn,
  engineNextTurn,
  mergeNextTurn,
  nextTurnFooter,
  profileLabel,
  type NextTurnSource,
  type NextTurnState,
  ranAgent,
} from "../../src/component/prompt/next-turn"
import { advancedRows } from "../../src/component/prompt/prompt-options"

const title = (name: string) => name[0]!.toUpperCase() + name.slice(1)
const state = (patch: Partial<NextTurnState> = {}): NextTurnState => ({
  sessionID: "ses_1",
  ownerEpoch: "epoch-1",
  revision: "1",
  ...patch,
})

describe("next-turn override", () => {
  test("a read is the owner's word; revisions are opaque and never ordered", () => {
    const shown = mergeNextTurn(new Map(), state({ revision: "3", pending: { agent: "plan" } }), "read").states
    expect(mergeNextTurn(shown, state({ revision: "2" }), "read").states.get("ses_1")?.revision).toBe("2")
    expect(mergeNextTurn(shown, state({ ownerEpoch: "epoch-2", revision: "1" }), "read").states.get("ses_1")?.ownerEpoch).toBe(
      "epoch-2",
    )
  })

  test("a write's answer moves the epoch only from the state it was written against", () => {
    const shown = mergeNextTurn(new Map(), state({ revision: "3" }), "read").states
    const wrote = { write: { sessionID: "ses_1", ownerEpoch: "epoch-1", revision: "3" } }
    expect(mergeNextTurn(shown, state({ ownerEpoch: "epoch-2", revision: "1", pending: { agent: "plan" } }), wrote).verdict).toBe(
      "taken",
    )
    expect(mergeNextTurn(shown, state({ revision: "3" }), wrote)).toEqual({ states: shown, verdict: "kept" })
    const moved = mergeNextTurn(shown, state({ ownerEpoch: "epoch-2", revision: "5" }), "read").states
    expect(mergeNextTurn(moved, state({ revision: "4" }), wrote)).toEqual({ states: moved, verdict: "ask" })
  })

  test("a delayed old read, a change notice and a refused write all end on what the owner holds", async () => {
    const reads: PromiseWithResolvers<NextTurnState>[] = []
    const listeners = new Set<(sessionID: string) => void>()
    const source: NextTurnSource = {
      read: () => {
        const read = Promise.withResolvers<NextTurnState>()
        reads.push(read)
        return read.promise
      },
      write: async () => {
        throw new Error("changed elsewhere")
      },
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      applied: () => undefined,
    }
    // refresh() attached its handler first, so it has run by the time the test's own await on the read resumes.
    const settled = (index: number) => reads[index]!.promise.catch(() => {})
    await createRoot(async (dispose) => {
      const nextTurn = createNextTurn(source)
      const fresh = state({ ownerEpoch: "epoch-new", revision: "2", pending: { agent: "plan" } })
      nextTurn.refresh("ses_1")
      nextTurn.refresh("ses_1")
      reads[1]!.resolve(fresh)
      await settled(1)
      reads[0]!.resolve(state({ ownerEpoch: "epoch-old", revision: "7" }))
      await settled(0)
      expect(nextTurn.get("ses_1")).toEqual(fresh)

      // A change notice asks the owner again; its answer is what is shown.
      listeners.forEach((listener) => listener("ses_1"))
      expect(reads).toHaveLength(3)
      const cleared = state({ ownerEpoch: "epoch-new", revision: "3" })
      reads[2]!.resolve(cleared)
      await settled(2)
      expect(nextTurn.get("ses_1")).toEqual(cleared)

      // Another session's notice never touches this one, and a session this TUI never asked about is not read.
      listeners.forEach((listener) => listener("ses_2"))
      expect(nextTurn.get("ses_1")).toEqual(cleared)
      expect(reads).toHaveLength(3)

      // A write the owner refuses keeps the shown override and asks the owner what it holds.
      await expect(nextTurn.write("ses_1", null)).rejects.toThrow("changed elsewhere")
      expect(nextTurn.get("ses_1")).toEqual(cleared)
      expect(reads).toHaveLength(4)
      dispose()
    })
  })

  test("a session opened twice is read once, and only sessions the TUI asked about follow changes", async () => {
    const reads: PromiseWithResolvers<NextTurnState>[] = []
    const asked: string[] = []
    const listeners = new Set<(sessionID: string) => void>()
    const source: NextTurnSource = {
      read: (sessionID) => {
        asked.push(sessionID)
        const read = Promise.withResolvers<NextTurnState>()
        reads.push(read)
        return read.promise
      },
      write: async () => {
        throw new Error("unused")
      },
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      applied: () => undefined,
    }
    await createRoot(async (dispose) => {
      const nextTurn = createNextTurn(source)
      // The prompt and the transcript both start showing the session.
      nextTurn.watch("ses_1")
      nextTurn.watch("ses_1")
      expect(asked).toEqual(["ses_1"])
      reads[0]!.resolve(state())
      await reads[0]!.promise
      nextTurn.watch("ses_1")
      expect(asked).toEqual(["ses_1"])

      listeners.forEach((listener) => listener("ses_other"))
      expect(asked).toEqual(["ses_1"])
      listeners.forEach((listener) => listener("ses_1"))
      expect(asked).toEqual(["ses_1", "ses_1"])
      dispose()
    })
  })

  test("the engine source asks the engine's capability once per client", async () => {
    const paths: string[] = []
    const body = { version: 1, kind: "ready", sessionID: "ses_1", ownerEpoch: "epoch-1", revision: "0", pending: null }
    const client = createOpencodeClient({
      baseUrl: "http://engine.invalid",
      fetch: Object.assign(
        async (input: URL | RequestInfo) => {
          const path = new URL(input instanceof Request ? input.url : input).pathname
          paths.push(path)
          return Response.json(path === "/global/health" ? { healthy: true, version: "1", nextTurnProfile: 1 } : body)
        },
        { preconnect: () => undefined },
      ),
    })
    const source = engineNextTurn({ client: () => client, on: () => () => {} })
    expect(await source.read("ses_1")).toEqual({ sessionID: "ses_1", ownerEpoch: "epoch-1", revision: "0" })
    await source.read("ses_1")
    expect(paths).toEqual(["/global/health", "/session/ses_1/next-turn", "/session/ses_1/next-turn"])
  })

  test("the engine's used override is its receipt part on that very message, and nothing else", () => {
    const source = engineNextTurn({
      client: () => {
        throw new Error("no requests")
      },
      on: () => () => {},
    })
    const profile = { agent: "plan", model: { providerID: "test", modelID: "other" }, variant: "max" }
    const receipt = { version: 1, id: "r1", sessionID: "ses_1", inputID: "msg_input", pendingID: "p1", profile }
    const part = (patch: object = {}) =>
      ({ id: "prt_1", sessionID: "ses_1", messageID: "msg_notice", type: "text", text: "applied", ignored: true,
        metadata: { vibetermNextTurn: receipt }, ...patch }) as const
    const applied = (parts: Parameters<typeof source.applied>[0]["parts"], sessionID = "ses_1", messageID = "msg_notice") =>
      source.applied({ sessionID, messageID, parts })
    expect(applied([part()])).toEqual({ profile, inputID: "msg_input" })
    const requested = { ...receipt, requested: "plan" }
    expect(applied([part({ metadata: { vibetermNextTurn: requested } })])).toEqual({ profile, inputID: "msg_input", requested: "plan" })
    expect(applied([part()], "ses_2")).toBeUndefined()
    expect(applied([part()], "ses_1", "msg_other")).toBeUndefined()
    expect(applied([part({ ignored: false })])).toBeUndefined()
    expect(applied([part({ metadata: { vibetermNextTurn: { ...receipt, version: 2 } } })])).toBeUndefined()
    expect(applied([part({ metadata: {} })])).toBeUndefined()
  })

  test("the agent a used override ran on is that of the step that read its input, else the receipt's", () => {
    const applied = { profile: { agent: "Hephaestus" }, inputID: "msg_input" }
    const receipt = { agent: "Sisyphus" }
    expect(ranAgent(applied, receipt, { parts: [] })).toBe("Sisyphus")
    expect(ranAgent(applied, receipt, { step: { agent: "Hephaestus" }, parts: [] })).toBe("Hephaestus")
    const subtask = { id: "prt_1", sessionID: "ses_1", messageID: "msg_input", type: "subtask", prompt: "", description: "", agent: "explore" } as const
    expect(ranAgent(applied, receipt, { step: { agent: "explore" }, parts: [subtask] })).toBe("Sisyphus")
    expect(ranAgent({ profile: {} }, receipt, { step: { agent: "Hephaestus" }, parts: [] })).toBeUndefined()
  })

  test("names the agent, then the model and variant, and says it lasts until used", () => {
    const pending = { agent: "plan", model: { providerID: "test", modelID: "other" }, variant: "max" }
    expect(profileLabel(pending, title)).toBe("Plan · test/other max")
    expect(profileLabel({ variant: "high" }, title)).toBe("high variant")
    expect(nextTurnFooter(state({ pending }), title)).toBe("Plan · test/other max · until used")
    expect(nextTurnFooter(state(), title)).toBe("Session's choice")
    expect(nextTurnFooter(state({ pending: {} }), title)).toBe("Session's choice")
    expect(changedNextTurn(state({ pending }), title)).toEqual(["next turn Plan · test/other max"])
    expect(changedNextTurn(state(), title)).toEqual([])
    expect(changedNextTurn(undefined, title)).toEqual([])
  })

  test("the modal lists the row first under the session, and only for a session whose owner offers it", () => {
    const base = { options: {}, defaultPriority: "P1" as const }
    const nextTurn = { footer: "Session's choice", changed: false }
    const rows = advancedRows({ ...base, session: true, nextTurn })
    expect(rows.map((row) => row.title)).toEqual(["Priority", "Auto-switch", "Auto-return", "Next turn"])
    expect(advancedRows({ ...base, session: true }).map((row) => row.title)).not.toContain("Next turn")
    expect(advancedRows({ ...base, session: false, nextTurn }).map((row) => row.title)).not.toContain("Next turn")
  })
})
