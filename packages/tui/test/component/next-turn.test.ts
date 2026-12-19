import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import {
  changedNextTurn,
  createNextTurn,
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
  revision: 1,
  ...patch,
})

describe("next-turn override", () => {
  test("an event only advances the revision of the owner already shown; any other epoch is left to a read", () => {
    const shown = mergeNextTurn(new Map(), state({ revision: 3, pending: { agent: "plan" } }), "read").states
    expect(mergeNextTurn(shown, state({ revision: 2 }), "event")).toEqual({ states: shown, verdict: "kept" })
    expect(mergeNextTurn(shown, state({ revision: 3 }), "event")).toEqual({ states: shown, verdict: "kept" })
    expect(mergeNextTurn(shown, state({ revision: 4 }), "event").states.get("ses_1")?.pending).toBeUndefined()
    // An opaque epoch that differs proves nothing: a delayed event from the former owner must not repaint.
    expect(mergeNextTurn(shown, state({ ownerEpoch: "epoch-0", revision: 9 }), "event")).toEqual({ states: shown, verdict: "ask" })
    expect(mergeNextTurn(new Map(), state(), "event").verdict).toBe("ask")
  })

  test("a read is the owner's word, but never an older revision of the epoch shown", () => {
    const shown = mergeNextTurn(new Map(), state({ revision: 3, pending: { agent: "plan" } }), "read").states
    expect(mergeNextTurn(shown, state({ revision: 2 }), "read").verdict).toBe("kept")
    expect(mergeNextTurn(shown, state({ ownerEpoch: "epoch-2", revision: 1 }), "read").states.get("ses_1")?.ownerEpoch).toBe(
      "epoch-2",
    )
  })

  test("a write's answer moves the epoch only from the state it was written against", () => {
    const shown = mergeNextTurn(new Map(), state({ revision: 3 }), "read").states
    const wrote = { write: { sessionID: "ses_1", ownerEpoch: "epoch-1", revision: 3 } }
    expect(mergeNextTurn(shown, state({ ownerEpoch: "epoch-2", revision: 1, pending: { agent: "plan" } }), wrote).verdict).toBe(
      "taken",
    )
    const moved = mergeNextTurn(shown, state({ ownerEpoch: "epoch-2", revision: 5 }), "read").states
    expect(mergeNextTurn(moved, state({ revision: 4 }), wrote)).toEqual({ states: moved, verdict: "ask" })
  })

  test("a delayed old read, an old owner's late event and a refused write all leave the shown override alone", async () => {
    const reads: PromiseWithResolvers<NextTurnState>[] = []
    const listeners = new Set<(state: NextTurnState) => void>()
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
      const fresh = state({ ownerEpoch: "epoch-new", revision: 2, pending: { agent: "plan" } })
      nextTurn.refresh("ses_1")
      nextTurn.refresh("ses_1")
      reads[1]!.resolve(fresh)
      await settled(1)
      reads[0]!.resolve(state({ ownerEpoch: "epoch-old", revision: 7 }))
      await settled(0)
      expect(nextTurn.get("ses_1")).toEqual(fresh)

      // The former owner's late event asks the owner again instead of repainting; its answer is the new owner.
      listeners.forEach((listener) => listener(state({ ownerEpoch: "epoch-old", revision: 8 })))
      expect(nextTurn.get("ses_1")).toEqual(fresh)
      expect(reads).toHaveLength(3)
      reads[2]!.resolve(fresh)
      await settled(2)
      expect(nextTurn.get("ses_1")).toEqual(fresh)

      // Another session's state never touches this one.
      listeners.forEach((listener) => listener({ sessionID: "ses_2", ownerEpoch: "epoch-new", revision: 9 }))
      expect(nextTurn.get("ses_1")).toEqual(fresh)

      // A write the owner refuses keeps the pending override and asks the owner what it holds.
      await expect(nextTurn.write("ses_1", null)).rejects.toThrow("changed elsewhere")
      expect(nextTurn.get("ses_1")).toEqual(fresh)
      expect(reads.length).toBeGreaterThan(3)
      dispose()
    })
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
