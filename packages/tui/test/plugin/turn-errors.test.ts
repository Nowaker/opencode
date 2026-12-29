import { expect, test } from "bun:test"
import type { TuiTurnErrorCard, TuiTurnErrorInput } from "@opencode-ai/plugin/tui"
import type { AssistantMessage } from "@opencode-ai/sdk/v2"
import { createRoot, createSignal } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { createPluginRuntime } from "../../src/plugin/runtime"
import { createTurnErrorCard, createTurnErrorTexts, describeTurnError } from "../../src/plugin/turn-errors"

const error = { name: "APIError", data: { message: "Bad Gateway", statusCode: 502 } }

test("a card is described once, again when its input changes, and takes later answers until then", () => {
  createRoot((dispose) => {
    const calls: { input: TuiTurnErrorInput; change: (card: TuiTurnErrorCard) => void }[] = []
    const runtime = createPluginRuntime()
    runtime.registerTurnErrors({
      describe(input, change) {
        calls.push({ input, change })
        return { title: "Down", details: () => "all", ...(input.newest ? { next: "Trying again" } : {}) }
      },
    })
    const [newest, setNewest] = createSignal(true)
    const card = createTurnErrorCard(runtime.turnErrors, () => ({ error, newest: newest() }))

    expect([card(), card(), card()].map((item) => item.next)).toEqual(["Trying again", "Trying again", "Trying again"])
    expect(calls).toHaveLength(1)
    calls[0].change({ title: "Down", details: () => "all", next: "Next look at 05:40" })
    expect(card().next).toBe("Next look at 05:40")

    setNewest(false)
    expect(card()).toMatchObject({ title: "Down" })
    expect(card().next).toBeUndefined()
    expect(calls).toHaveLength(2)
    expect(calls[0].input.signal.aborted).toBe(true)
    calls[0].change({ title: "Late", details: () => "" })
    expect(card().title).toBe("Down")

    dispose()
    expect(calls[1].input.signal.aborted).toBe(true)
  })
})

test("without a source, or when it throws, the error speaks for itself", () => {
  const broken = {
    describe() {
      throw new Error("plugin broke")
    },
  }
  for (const source of [undefined, broken]) {
    const card = describeTurnError(source, { error, newest: true })
    expect(card.title).toBe("Bad Gateway")
    expect(card.details()).toBe(`Bad Gateway\n\n${JSON.stringify({ name: "APIError", statusCode: 502 }, null, 2)}`)
  }
})

test("details that throw or are not a function never break a reader, in the first answer and in a later one", () => {
  createRoot((dispose) => {
    const stored = `Bad Gateway\n\n${JSON.stringify({ name: "APIError", statusCode: 502 }, null, 2)}`
    const answer = (details: unknown) => ({ title: "Down", details }) as TuiTurnErrorCard
    const throws = () => {
      throw new Error("details broke")
    }
    const cases: [unknown, string][] = [
      ["an older plugin's text", "an older plugin's text"],
      [throws, stored],
      [undefined, stored],
      [() => 42, stored],
    ]
    for (const [details, shown] of cases) {
      const later: { change?: (card: TuiTurnErrorCard) => void } = {}
      const source = {
        describe: (_: TuiTurnErrorInput, change: (card: TuiTurnErrorCard) => void) => {
          later.change = change
          return answer(details)
        },
      }
      const card = createTurnErrorCard(() => source, () => ({ error, newest: true }))
      expect([card().title, card().details()]).toEqual(["Down", shown])
      later.change?.({ ...answer(details), title: "Later" })
      expect([card().title, card().details()]).toEqual(["Later", shown])
    }
    dispose()
  })
})

// message.updated reconciles the stored message in place, so its error is the same object with other text.
test("the card and the find follow an error the store changes in place", () => {
  createRoot((dispose) => {
    const calls: string[] = []
    const runtime = createPluginRuntime()
    runtime.registerTurnErrors({
      describe({ error }) {
        const text = (error.data as { message: string }).message
        calls.push(text)
        return { title: text, details: () => `all of ${text}` }
      },
    })
    const stored = (message: string) =>
      ({ id: "msg_1", sessionID: "ses_1", providerID: "test", modelID: "model", error: { name: "APIError", data: { message } } }) as AssistantMessage
    const [store, setStore] = createStore({ message: stored("first") })
    const same = store.message.error
    const card = createTurnErrorCard(runtime.turnErrors, () => ({ error: store.message.error!, newest: true }))
    const texts = createTurnErrorTexts(runtime.turnErrors)
    expect([card().title, texts(store.message)?.details()]).toEqual(["first", "all of first"])

    setStore("message", reconcile(stored("second")))
    expect(store.message.error).toBe(same)
    expect([card().title, card().details(), texts(store.message)?.details()]).toEqual(["second", "all of second", "all of second"])

    // An update that leaves the error as it was asks nothing again.
    const asked = calls.length
    setStore("message", reconcile(stored("second")))
    expect([card().title, texts(store.message)?.title]).toEqual(["second", "second"])
    expect(calls).toHaveLength(asked)
    dispose()
  })
})

test("the complete error is put together once, and only for a reader", () => {
  const state = { reads: 0 }
  const card = describeTurnError({ describe: () => ({ title: "Down", details: () => `read ${++state.reads}` }) }, { error, newest: true })
  expect(card.title).toBe("Down")
  expect(state.reads).toBe(0)
  expect([card.details(), card.details()]).toEqual(["read 1", "read 1"])
})

test("a find describes a stored error once per source", () => {
  const runtime = createPluginRuntime()
  const texts = createTurnErrorTexts(runtime.turnErrors)
  const message = { id: "msg_1", sessionID: "ses_1", providerID: "test", modelID: "model", error } as AssistantMessage
  expect(texts(message)?.title).toBe("Bad Gateway")
  const state = { calls: 0 }
  const dispose = runtime.registerTurnErrors({ describe: () => ({ title: `Call ${++state.calls}`, details: () => "" }) })
  expect([texts(message)?.title, texts(message)?.title]).toEqual(["Call 1", "Call 1"])
  dispose()
  expect(texts(message)?.title).toBe("Bad Gateway")
})
