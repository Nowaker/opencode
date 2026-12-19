import { describe, expect, test } from "bun:test"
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

      // Another session's notice never touches this one.
      listeners.forEach((listener) => listener("ses_2"))
      expect(nextTurn.get("ses_1")).toEqual(cleared)

      // A write the owner refuses keeps the shown override and asks the owner what it holds.
      await expect(nextTurn.write("ses_1", null)).rejects.toThrow("changed elsewhere")
      expect(nextTurn.get("ses_1")).toEqual(cleared)
      expect(reads.length).toBeGreaterThan(4)
      dispose()
    })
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
    expect(applied([part()])).toEqual(profile)
    expect(applied([part()], "ses_2")).toBeUndefined()
    expect(applied([part()], "ses_1", "msg_other")).toBeUndefined()
    expect(applied([part({ ignored: false })])).toBeUndefined()
    expect(applied([part({ metadata: { vibetermNextTurn: { ...receipt, version: 2 } } })])).toBeUndefined()
    expect(applied([part({ metadata: {} })])).toBeUndefined()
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
