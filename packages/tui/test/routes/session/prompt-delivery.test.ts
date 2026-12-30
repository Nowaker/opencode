import { describe, expect, test } from "bun:test"
import type { AssistantMessage, Message, Part, UserMessage } from "@opencode-ai/sdk/v2"
import {
  DeliveryLabel,
  LATER_WAKE_DELAY_MS,
  deliveryBadge,
  inboxWake,
  overruledProfile,
  promptDeliveries,
  queuedPromptBody,
  QUEUE_WAIT_SHOWN_AFTER_MS,
  queueWait,
  transcriptOrder,
  turnWork,
  type InboxWake,
} from "../../../src/routes/session/prompt-delivery"

const sessionID = "ses_test"

function user(id: string, created = 0): Message {
  return {
    id,
    sessionID,
    role: "user",
    time: { created },
    agent: "build",
    model: { providerID: "test", modelID: "test" },
  }
}

function assistant(id: string, parentID: string, finish?: string, created = 0): Message {
  return {
    id,
    sessionID,
    role: "assistant",
    time: finish ? { created, completed: created + 1 } : { created },
    parentID,
    modelID: "test",
    providerID: "test",
    mode: "build",
    agent: "build",
    path: { cwd: "/", root: "/" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    finish,
  }
}

// A compaction's summary: finished, or failed when it carries an error, or still running without a finish.
const summary = (id: string, parentID: string, state: "finished" | "failed" | "running" = "finished") =>
  ({
    ...assistant(id, parentID, state === "running" ? undefined : "stop"),
    summary: true,
    ...(state === "failed" ? { error: { name: "UnknownError", data: { message: "failed" } } } : {}),
  }) as Message

const deliveries = (
  messages: Message[],
  busy: boolean,
  options: { paused?: boolean; inbox?: Record<string, InboxWake>; gap?: number } = {},
) =>
  promptDeliveries(messages, {
    busy,
    gap: options.gap,
    paused: options.paused ?? false,
    inbox: (messageID) => options.inbox?.[messageID],
  })

const states = (messages: Message[], busy: boolean, options: Parameters<typeof deliveries>[2] = {}) =>
  Object.fromEntries([...deliveries(messages, busy, options)].map(([id, delivery]) => [id, delivery.state]))

function text(body: string): Part {
  return { id: "prt_1", sessionID, messageID: "msg_1", type: "text", text: body }
}

const delivered = (fields: string[]) =>
  text(["[vibeterm_metadata]", "call: vibeterm_prompt_session", ...fields, "[/vibeterm_metadata]", "", "---", "", "body"].join("\n"))

describe("promptDeliveries", () => {
  test("a prompt sent while a step streams is queued until a step reads it", () => {
    expect(states([user("p"), assistant("a1", "p"), user("q")], true)).toEqual({ p: "started", q: "queued" })
  })

  test("a prompt read by the next step after tool calls was read mid-turn", () => {
    const messages = [user("p"), assistant("a1", "p", "tool-calls"), user("q"), assistant("a2", "q")]
    expect(states(messages, true)).toEqual({ p: "started", q: "mid-turn" })
  })

  test("two prompts read at the same tool boundary were both read mid-turn", () => {
    const messages = [user("p"), assistant("a1", "p", "tool-calls"), user("q1"), user("q2"), assistant("a2", "q2")]
    expect(states(messages, true)).toEqual({ p: "started", q1: "mid-turn", q2: "mid-turn" })
  })

  test("a prompt the turn steps past stays queued, and is not mid-turn once the next turn reads it", () => {
    const held = [user("p"), assistant("a1", "p", "tool-calls"), user("q"), assistant("a2", "p")]
    expect(states(held, true)).toEqual({ p: "started", q: "queued" })
    expect(states([...held.slice(0, 3), assistant("a2", "p", "stop"), assistant("a3", "q", "stop")], false)).toEqual({
      p: "started",
      q: "started",
    })
  })

  test("a prompt answered after the turn's final answer was not read mid-turn", () => {
    const messages = [user("p"), assistant("a1", "p", "stop"), user("q"), assistant("a2", "q", "stop")]
    expect(states(messages, false)).toEqual({ p: "started", q: "started" })
  })

  test.each(["reject", "cancel"] as const)("a prompt sent after a person ended the turn at a tool call (%s) started a turn", (ended) => {
    const stopped = { ...assistant("a1", "p", "tool-calls"), ended } as Message
    expect(states([user("p"), stopped, user("q"), assistant("a2", "q")], true)).toEqual({ p: "started", q: "started" })
  })

  test("the prompt that starts a turn is never queued, and nothing is queued while idle", () => {
    expect(states([user("p"), assistant("a1", "p", "stop"), user("q")], true)).toEqual({ p: "started" })
    expect(states([user("p"), assistant("a1", "p"), user("q")], false)).toEqual({ p: "started" })
  })

  test("a prompt held while the session is paused reads PAUSED, busy or idle", () => {
    const busy = [user("p"), assistant("a1", "p"), user("q")]
    expect(states(busy, true, { paused: true })).toEqual({ p: "started", q: "paused" })
    const stopped = [user("p"), assistant("a1", "p", "tool-calls"), user("q1"), user("q2")]
    expect(states(stopped, false, { paused: true })).toEqual({ p: "started", q1: "paused", q2: "paused" })
  })

  test("a paused session's read prompts carry no badge", () => {
    const messages = [user("p"), assistant("a1", "p", "stop"), user("q"), assistant("a2", "q", "stop")]
    expect(states(messages, false, { paused: true })).toEqual({ p: "started", q: "started" })
  })

  test("a note that starts no turn reads INBOX until a step reads it, busy, idle or paused", () => {
    const inbox = { q: "never" as const }
    expect(states([user("p"), assistant("a1", "p", "stop"), user("q")], false, { inbox })).toEqual({ p: "started", q: "inbox" })
    expect(states([user("p"), assistant("a1", "p"), user("q")], true, { inbox })).toEqual({ p: "started", q: "inbox" })
    expect(states([user("p"), assistant("a1", "p", "stop"), user("q")], false, { inbox, paused: true })).toEqual({
      p: "started",
      q: "inbox",
    })
    const read = [user("p"), assistant("a1", "p", "stop"), user("q"), assistant("a2", "q", "stop")]
    expect(states(read, false, { inbox })).toEqual({ p: "started", q: "started" })
    const readMidTurn = [user("p"), assistant("a1", "p", "tool-calls"), user("q"), assistant("a2", "q", "stop")]
    expect(states(readMidTurn, false, { inbox })).toEqual({ p: "started", q: "mid-turn" })
  })

  test("a wake=later note wakes 30 minutes after the earliest unread wake=later note, and not while paused", () => {
    const messages = [user("p"), assistant("a1", "p", "stop"), user("q1", 1_000), user("q2", 5_000), user("q3", 9_000)]
    const inbox = { q1: "never" as const, q2: "later" as const, q3: "later" as const }
    const result = deliveries(messages, false, { inbox })
    expect(result.get("q1")).toEqual({ state: "inbox" })
    expect(result.get("q2")).toEqual({ state: "inbox", wakesAt: 5_000 + LATER_WAKE_DELAY_MS })
    expect(result.get("q3")).toEqual({ state: "inbox", wakesAt: 5_000 + LATER_WAKE_DELAY_MS })
    expect(deliveries(messages, false, { inbox, paused: true }).get("q2")).toEqual({ state: "inbox" })
  })

  test("a read prompt says when the step that read it began", () => {
    const messages = [
      user("p", 10),
      assistant("a1", "p", "tool-calls", 12),
      user("q", 20),
      assistant("a2", "p", "tool-calls", 25),
      assistant("a3", "q", "stop", 30),
      user("r", 40),
      assistant("a4", "r", "stop", 45),
    ]
    expect(
      [...deliveries(messages, false)].map(([id, item]) => [id, item.state, "step" in item && item.step.time.created]),
    ).toEqual([
      ["p", "started", 12],
      ["q", "mid-turn", 30],
      ["r", "started", 45],
    ])
  })

  test("a prompt waits through a compaction that runs or fails, and the next step reads it", () => {
    const waiting = [user("p"), assistant("a1", "p", "tool-calls"), user("q"), user("c")]
    expect(states([...waiting, summary("s", "c", "running")], true).q).toBe("queued")
    const failed = [...waiting, summary("s", "c", "failed")]
    expect(states(failed, true).q).toBe("queued")
    expect(states([...failed, assistant("a2", "q")], true).q).toBe("mid-turn")
    expect(states([...failed, user("r"), assistant("a2", "r")], true).r).toBe("started")
  })

  test("a prompt a finished summary took in no longer waits, and no step is named for it", () => {
    const messages = [user("p"), assistant("a1", "p", "tool-calls"), user("q"), user("c"), summary("s", "c")]
    expect(deliveries(messages, true).has("q")).toBe(false)
    expect(deliveries([...messages, user("r"), assistant("a2", "r")], true).has("q")).toBe(false)
  })

  test("behind a gap of unloaded history, prompts before it are read at an unknown time and later ones still wait", () => {
    // The turn's own prompt is in the gap, so its steps name a parent that is not loaded.
    const messages = [user("p0"), assistant("a9", "hidden", "tool-calls"), user("q"), assistant("a10", "hidden")]
    expect(states(messages, true, { gap: 1 })).toEqual({ q: "queued" })
  })
})

describe("transcriptOrder", () => {
  const order = (messages: Message[], options: { gap?: number; still?: string[] } = {}) =>
    transcriptOrder(messages, { gap: options.gap, waits: (id) => !options.still?.includes(id) }).map((item) => item.id)

  test("an unread prompt stays below every step that runs without it", () => {
    const messages = [user("p"), assistant("a1", "p", "tool-calls"), user("q"), assistant("a2", "p", "tool-calls")]
    expect(order(messages)).toEqual(["p", "a1", "a2", "q"])
    expect(order([...messages, assistant("a3", "p")])).toEqual(["p", "a1", "a2", "a3", "q"])
  })

  test("a read prompt keeps its place just before the step that read it", () => {
    const messages = [
      user("p"),
      assistant("a1", "p", "tool-calls"),
      user("q"),
      assistant("a2", "p", "tool-calls"),
      assistant("a3", "q", "tool-calls"),
      assistant("a4", "q", "stop"),
    ]
    expect(order(messages)).toEqual(["p", "a1", "a2", "q", "a3", "a4"])
  })

  test("prompts keep their arrival order, whether they wait together or one step reads them together", () => {
    const messages = [
      user("p"),
      assistant("a1", "p", "tool-calls"),
      user("q1"),
      assistant("a2", "p", "tool-calls"),
      user("q2"),
    ]
    expect(order(messages)).toEqual(["p", "a1", "a2", "q1", "q2"])
    expect(order([...messages, assistant("a3", "q2")])).toEqual(["p", "a1", "a2", "q1", "q2", "a3"])
    expect(order([...messages, assistant("a3", "q1")])).toEqual(["p", "a1", "a2", "q1", "a3", "q2"])
  })

  test("a prompt that waited through a failed compaction moves below it, one a summary took in stays", () => {
    const messages = [user("p"), assistant("a1", "p", "tool-calls"), user("q"), user("c")]
    const failed = [...messages, summary("s", "c", "failed")]
    expect(order(failed, { still: ["c"] })).toEqual(["p", "a1", "c", "s", "q"])
    expect(order([...failed, assistant("a2", "q")], { still: ["c"] })).toEqual(["p", "a1", "c", "s", "q", "a2"])
    expect(order([...messages, summary("s", "c")], { still: ["c"] })).toEqual(["p", "a1", "q", "c", "s"])
  })

  test("what never waits for a turn, such as a notice, stays where it arrived", () => {
    const messages = [user("p"), assistant("a1", "p", "tool-calls"), user("n"), assistant("a2", "p")]
    expect(order(messages, { still: ["n"] })).toEqual(["p", "a1", "n", "a2"])
  })

  test("nothing crosses a gap of unloaded history", () => {
    const messages = [user("p0"), assistant("a9", "hidden", "tool-calls"), user("q"), assistant("a10", "hidden")]
    expect(order(messages, { gap: 1 })).toEqual(["p0", "a9", "a10", "q"])
  })

  test("a history in reading order comes back as it is", () => {
    const messages = [user("p"), assistant("a1", "p", "stop"), user("q"), assistant("a2", "q", "stop"), user("r")]
    expect(transcriptOrder(messages, { waits: () => true })).toBe(messages)
  })
})

describe("inboxWake", () => {
  test("reads the wake a Vibeterm delivery asked for", () => {
    expect(inboxWake([delivered(["wake: never"])])).toBe("never")
    expect(inboxWake([delivered(["wake: later"])])).toBe("later")
    expect(inboxWake([delivered(["delivery: queued without starting a turn - you read it at the next tool step"])])).toBe(
      "never",
    )
  })

  test("a typed prompt, a wake=now delivery or a question answer starts a turn", () => {
    expect(inboxWake([text("plain prompt")])).toBeUndefined()
    expect(inboxWake([delivered(["effect: delivered as a user message"])])).toBeUndefined()
    expect(inboxWake([delivered(["delivery: delivered, and a turn was started so you would read it now"])])).toBeUndefined()
    expect(inboxWake([delivered(["continuation_dispatch: {}"])])).toBeUndefined()
  })

  // msg_26d19da5f001TuZwepssnLwYOL, as vibeterm-api's queue-only prompt stored it: no wake field.
  const queued = (fields: string[], body = "testing c-s-enter") =>
    ["[vibeterm_metadata]", ...fields, "[/vibeterm_metadata]", "", "---", "", body].join("\n")
  const envelope = ["call: vibeterm_api_queue_prompt", "delivery_id: dlv_000000000001S54TgyMsmPz5KZ"]

  test("a prompt queued through vibeterm-api waits for the next turn, with or without its origin line", () => {
    expect(inboxWake([text(queued([...envelope, "vibeterm: m4max"]))])).toBe("never")
    expect(inboxWake([text(queued(envelope))])).toBe("never")
    for (const body of ["testing c-s-enter", "> quoted\nsecond line", "\n\n  \nafter blank lines  \n\n", "---\nrule first", " \t"]) {
      expect(queuedPromptBody(queued([...envelope, "vibeterm: m4max"], body))).toBe(body)
      expect(inboxWake([text(queued(envelope, body))])).toBe("never")
    }
  })

  // msg_290893998001MGelnRZ06HpkOT: opencode-tools' withSessionProfile puts its ticket first in the leading block.
  const ticket = "profile_override: e00aa110-ef06-49d3-bbdd-15e16bd8fc70"

  test("a queued prompt carrying the session-profile ticket is still a queued prompt", () => {
    const body = "Demo queued note: please list three colors when you next run."
    const stamped = queued([ticket, ...envelope, "vibeterm: m2pro"], body)
    expect(queuedPromptBody(stamped)).toBe(body)
    expect(inboxWake([text(stamped)])).toBe("never")
    expect(inboxWake([text(queued([ticket, ...envelope]))])).toBe("never")
  })

  test("only the exact leading queue envelope counts as one", () => {
    const exact = queued([...envelope, "vibeterm: m4max"])
    const notQueued = [
      `pasted:\n${exact}`,
      ` ${exact}`,
      `plain prompt\n\n---\n\n${exact}`,
      queued(["call: vibeterm_prompt_session", "delivery_id: dlv_1"]),
      queued([envelope[0]]),
      queued([...envelope, "vibeterm: m4max", "wake: now"]),
      queued([envelope[1], envelope[0]]),
      exact.replace("\n\n---\n\n", "\n\n"),
      `[vibeterm_metadata]\nprofile_override: p\n[/vibeterm_metadata]\n\n${exact}`,
      `${queued(["call: vibeterm_prompt_session"])}\n\n${exact}`,
      queued(["profile_override: p", ...envelope]),
      queued([ticket, ticket, ...envelope]),
      queued([...envelope, ticket]),
    ]
    for (const body of notQueued) {
      expect(queuedPromptBody(body)).toBeUndefined()
      expect(inboxWake([text(body)])).toBeUndefined()
    }
  })
})

describe("deliveryBadge", () => {
  const time = (at: number) => `t${at}`
  const step = assistant("a1", "p") as AssistantMessage
  test("each state reads its label, and a wake=later note names its wake", () => {
    expect(deliveryBadge({ state: "queued" }, time)).toBe(DeliveryLabel.queued)
    expect(deliveryBadge({ state: "paused" }, time)).toBe(DeliveryLabel.paused)
    expect(deliveryBadge({ state: "inbox" }, time)).toBe(DeliveryLabel.inbox)
    expect(deliveryBadge({ state: "inbox", wakesAt: 42 }, time)).toBe(`${DeliveryLabel.inbox} - wakes t42`)
    expect(deliveryBadge({ state: "mid-turn", step }, time)).toBeUndefined()
    expect(deliveryBadge({ state: "started", step }, time)).toBeUndefined()
  })
})

describe("overruledProfile", () => {
  const prompt = user("q") as UserMessage
  const step = assistant("a1", "q") as AssistantMessage

  test("a step on the profile the prompt asked for overruled nothing", () => {
    expect(overruledProfile(prompt, step)).toBeUndefined()
    expect(overruledProfile(prompt, { ...step, variant: "default" })).toBeUndefined()
    // The server sends an unset variant as null.
    const sent = JSON.parse(JSON.stringify({ ...step, variant: null })) as AssistantMessage
    expect(overruledProfile(prompt, sent)).toBeUndefined()
  })

  test("a step on another agent, model or variant names both", () => {
    expect(overruledProfile(prompt, { ...step, agent: "plan" })?.ran.agent).toBe("plan")
    expect(overruledProfile(prompt, { ...step, variant: "high" })).toEqual({
      asked: { agent: "build", providerID: "test", modelID: "test", variant: undefined },
      ran: { agent: "build", providerID: "test", modelID: "test", variant: "high" },
    })
    const asked = { ...prompt, model: { ...prompt.model, modelID: "other" } }
    expect(overruledProfile(asked, step)?.asked.modelID).toBe("other")
  })
})

describe("what a queued prompt waits for", () => {
  const tool = (name: string, start: number, status: "running" | "completed" = "running") =>
    ({
      id: `prt_${name}`,
      sessionID,
      messageID: "msg_2",
      type: "tool",
      callID: name,
      tool: name,
      state: status === "running" ? { status, input: {}, time: { start } } : { status, input: {}, output: "", title: "", metadata: {}, time: { start, end: start + 1 } },
    }) as Part
  const work = (messages: Message[], parts: Record<string, Part[]> = {}) => turnWork(messages, (id) => parts[id] ?? [])

  test("is the running calls of the newest step, longest first", () => {
    const messages = [user("msg_1"), assistant("msg_0", "msg_1", "tool-calls"), assistant("msg_2", "msg_1"), user("msg_3")]
    const running = work(messages, {
      msg_0: [tool("left_over", 1)],
      msg_2: [tool("done", 2, "completed"), tool("bash", 40), tool("second_brain_find", 10)],
    })
    expect(running.map((item) => [item.call?.tool, item.start])).toEqual([["second_brain_find", 10], ["bash", 40]])
  })

  test("is a compaction only while its summary is being written", () => {
    expect(work([user("msg_1"), summary("msg_2", "msg_1", "running")])).toEqual([{ start: 0 }])
    expect(work([user("msg_1"), summary("msg_2", "msg_1")])).toEqual([])
    expect(work([user("msg_1"), summary("msg_2", "msg_1", "failed")])).toEqual([])
  })

  test("is said once the prompt has waited long enough, with the longest call's time", () => {
    const running = work([user("msg_1"), assistant("msg_2", "msg_1")], { msg_2: [tool("second_brain_find", 1_000), tool("bash", 2_000), tool("glob", 3_000)] })
    const wait = (created: number, now: number, items = running) => queueWait(items, { created, now, name: (call) => call.tool })
    expect(wait(68_000, 68_000 + QUEUE_WAIT_SHOWN_AFTER_MS - 1)).toBeUndefined()
    expect(wait(68_000, 68_000 + QUEUE_WAIT_SHOWN_AFTER_MS)).toBe("waits for second_brain_find, 1m 12s +2")
    expect(wait(68_000, 73_000, running.slice(0, 1))).toBe("waits for second_brain_find, 1m 12s")
    expect(wait(0, 9_000, [{ start: 0 }])).toBe("waits for compaction, 9s")
    expect(wait(0, 60_000, [])).toBeUndefined()
  })
})
