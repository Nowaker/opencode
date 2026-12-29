import { describe, expect, test } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Effect } from "effect"
import { Session as SessionNs } from "@/session/session"
import { MessageV2 } from "../../src/session/message-v2"
import { SessionRuntime } from "../../src/session/runtime"
import { MessageID } from "../../src/session/schema"
import { testEffect } from "../lib/effect"

const user = (id: string, created: number) => ({ id, role: "user", created })
const step = (id: string, parentID: string, created: number, completed?: number) => ({
  id,
  role: "assistant",
  parentID,
  created,
  completed,
})

describe("SessionRuntime.total", () => {
  test("adds up each turn from its prompt to its last step, skipping the idle time between turns", () => {
    const steps = [
      user("msg_1", 1_000),
      step("msg_2", "msg_1", 1_200, 30_000),
      step("msg_3", "msg_1", 30_100, 61_000),
      user("msg_4", 500_000),
      step("msg_5", "msg_4", 500_300, 528_000),
    ]
    expect(SessionRuntime.total(steps)).toBe(60_000 + 28_000)
  })

  test("a running step counts up to now", () => {
    const steps = [user("msg_1", 1_000), step("msg_2", "msg_1", 1_100)]
    expect(SessionRuntime.total(steps, { since: 1_050, now: 11_000 })).toBe(10_000)
  })

  test("an unfinished step of an earlier turn does not count the idle time after it", () => {
    const before = [user("msg_1", 1_000), step("msg_2", "msg_1", 1_100), user("msg_3", 500_000)]
    // The new turn has no step yet, then its first one.
    expect(SessionRuntime.total(before, { since: 500_100, now: 501_000 })).toBe(100)
    const running = [...before, step("msg_4", "msg_3", 500_200)]
    expect(SessionRuntime.total(running, { since: 500_100, now: 501_000 })).toBe(100 + 1_000)
  })

  test("a step that never completed counts nothing past its start once the session is idle", () => {
    expect(SessionRuntime.total([user("msg_1", 1_000), step("msg_2", "msg_1", 1_100)])).toBe(100)
  })

  test("a prompt queued during a turn does not count the overlap twice", () => {
    const steps = [
      user("msg_1", 0),
      user("msg_2", 5_000),
      step("msg_3", "msg_1", 100, 10_000),
      step("msg_4", "msg_2", 10_000, 20_000),
    ]
    expect(SessionRuntime.total(steps)).toBe(20_000)
  })

  test("nothing run yet is zero", () => {
    expect(SessionRuntime.total([user("msg_1", 1_000)], { since: 1_000, now: 5_000 })).toBe(0)
  })
})

const it = testEffect(LayerNode.compile(LayerNode.group([SessionNs.node, MessageV2.node, SessionProjector.node])))

describe("SessionRuntime.read", () => {
  it.instance("reads every stored turn, beyond any page the TUI loads", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const created = yield* session.create({})
      const turns = 150
      for (let turn = 0; turn < turns; turn++) {
        const start = 1_000_000 + turn * 100_000
        const prompt = MessageID.ascending()
        yield* session.updateMessage({
          id: prompt,
          sessionID: created.id,
          role: "user",
          time: { created: start },
          agent: "test",
          model: { providerID: "test", modelID: "test" },
          tools: {},
        } as unknown as SessionV1.Info)
        yield* session.updateMessage({
          id: MessageID.ascending(),
          sessionID: created.id,
          role: "assistant",
          parentID: prompt,
          time: { created: start + 500, completed: start + 2_000 },
          modelID: "test",
          providerID: "test",
          mode: "test",
          agent: "test",
          path: { cwd: "/", root: "/" },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        } as unknown as SessionV1.Info)
      }
      expect(yield* SessionRuntime.read(created.id)).toEqual({ ms: turns * 2_000 })
      yield* session.remove(created.id).pipe(Effect.ignore)
    }),
  )
})
