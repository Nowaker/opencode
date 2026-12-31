import assert from "node:assert/strict"
import { beforeEach, expect, test } from "bun:test"
import { InputRenderable } from "@opentui/core"
import { createRoot } from "solid-js"
import type { ComposerAdmissionGuard, ComposerObservation } from "@opencode/plugin/tui/context"
import { takeDraft } from "../src/component/prompt/draft-stash"
import { usePromptRef } from "../src/context/prompt"
import { draftText, frameText, mountCatalogSubmit } from "./fixture/catalog-submit"
import { mountComposer } from "./fixture/composer"
import { directory, json } from "./fixture/tui-client"

beforeEach(() => takeDraft(undefined))

const allowGuard = (): ComposerAdmissionGuard => ({
  check: () => ({ status: "allow" }),
  claim: () => ({ status: "allow" }),
  release: () => {},
})

async function mountedAdmission(setup: Awaited<ReturnType<typeof mountComposer>>) {
  let admission: ReturnType<typeof usePromptRef>["admission"] | undefined
  setup.context.ui.slot({
    append: "app",
    render: () => {
      admission = usePromptRef().admission
      return null
    },
  })
  await setup.waitFor(() => admission !== undefined)
  assert.ok(admission)
  return admission
}

test.each([
  ["distinct guard objects", false],
  ["the same guard object", true],
] as const)("admission guard disposers own registrations, not guard objects (%s)", async (_label, same) => {
  await using setup = await mountComposer()
  const admission = await mountedAdmission(setup)
  const register = setup.composer.registerAdmissionGuard
  assert.ok(register)
  const first = allowGuard()
  const second = same ? first : allowGuard()
  const disposeFirst = register(first)
  expect(admission.current).toBe(first)
  const disposeSecond = register(second)
  expect(admission.current).toBe(second)

  disposeFirst()
  disposeFirst()
  expect(admission.current).toBe(second)
  disposeSecond()
  expect(admission.current).toBeUndefined()

  const disposeThird = register(second)
  disposeSecond()
  expect(admission.current).toBe(second)
  disposeThird()
  expect(admission.current).toBeUndefined()
}, 20000)

test("subscriptions created by a Solid owner end with that owner while the TUI stays active", async () => {
  await using setup = await mountComposer()
  await setup.waitFor(() => setup.composer.current().status === "ready")
  const values: ComposerObservation[] = []
  using owner = createRoot((dispose) => {
    setup.composer.subscribe((value) => values.push(value))
    return { [Symbol.dispose]: dispose }
  })
  expect(values).toHaveLength(1)
  owner[Symbol.dispose]()
  await setup.mockInput.typeText("after owner cleanup")
  expect(values).toHaveLength(1)
  expect(setup.composer.current()).toMatchObject({ status: "ready", draft: { text: "after owner cleanup" } })
}, 20000)

test("a session whose composer a question replaces reports the request, then the composer again", async () => {
  const form = {
    id: "frm_observation",
    sessionID: "ses_observation_a",
    title: "Pending question",
    fields: [{ key: "answer", type: "string", title: "Question answer" }],
  }
  await using setup = await mountComposer({
    args: { sessionID: form.sessionID },
    fetch: (url) => (url.pathname === `/api/session/${form.sessionID}/form` ? json({ data: [form] }) : undefined),
  })
  await setup.waitForFrame((frame) => frame.includes(form.title))
  await setup.mockInput.typeText("question text")
  expect(setup.composer.current()).toEqual({
    status: "unavailable",
    reason: "request",
    sessionID: form.sessionID,
    request: { kind: "form", id: form.id, text: "question text", edited: true },
  })
  setup.events.emit({
    id: "evt_observation_settled",
    created: 1,
    type: "form.replied",
    location: { directory },
    data: { id: form.id, sessionID: form.sessionID, answer: { answer: "question text" } },
  })
  await setup.waitFor(() => setup.composer.current().status === "ready")
  expect(setup.composer.current()).toMatchObject({
    sessionID: "ses_observation_a",
    draft: { text: "", caret: 0, selection: { anchor: 0, focus: 0 } },
  })
}, 20000)

test("deactivation disposes composer subscriptions and the live guard, and denies retained registrations", async () => {
  await using setup = await mountComposer()
  await setup.waitFor(() => setup.composer.current().status === "ready")
  const admission = await mountedAdmission(setup)
  const guard = allowGuard()
  assert.ok(setup.composer.registerAdmissionGuard)
  setup.composer.registerAdmissionGuard(guard)
  expect(admission.current).toBe(guard)
  await setup.mockInput.typeText("draft")
  setup.mockInput.pressKey("p", { ctrl: true })
  await setup.waitFor(() => setup.renderer.currentFocusedEditor instanceof InputRenderable)
  await setup.mockInput.typeText("plugins")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("fixture.composer-observation"))
  await setup.waitFor(() => setup.renderer.currentFocusedEditor instanceof InputRenderable)
  await setup.mockInput.typeText("composer-observation")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("inactive"))
  expect(setup.composer.current()).toEqual({ status: "unavailable", reason: "disposed" })
  expect(admission.current).toBeUndefined()
  const disposeLate = setup.composer.registerAdmissionGuard(guard)
  expect(admission.current).toBeUndefined()
  disposeLate()
  const count = setup.changes.length
  setup.mockInput.pressEscape()
  await setup.mockInput.typeText(" after unload")
  expect(setup.changes).toHaveLength(count)
}, 20000)

test.each(["throw", "promise"] as const)("an admission check that returns no synchronous verdict keeps the draft (%s)", async (invalid) => {
  await using setup = await mountCatalogSubmit({ gate: "metadata" })
  await Promise.all([
    setup.context.data.location.agent.sync(setup.location.ref),
    setup.context.data.location.model.sync(setup.location.ref),
    setup.context.data.session.sync("ses_observation_a"),
  ])
  expect(setup.local.model.available()).toBe(true)
  const guard = allowGuard()
  if (invalid === "throw") {
    guard.check = () => { throw new Error("Fixture guard failed") }
  } else {
    // An untyped JS plugin can install a function whose result violates the SDK contract.
    Object.defineProperty(guard, "check", { value: () => Promise.resolve({ status: "allow" }) })
  }
  assert.ok(setup.composer.registerAdmissionGuard)
  const dispose = setup.composer.registerAdmissionGuard(guard)
  setup.renderer.stdin.emit("data", Buffer.from(`${draftText}\r`))
  await setup.waitForFrame((frame) => frameText(frame).includes("Could not check for a duplicate"))
  expect(setup.draft().text).toBe(draftText)
  expect(setup.wire.writes).toHaveLength(0)

  dispose()
  setup.mockInput.pressEnter()
  await setup.wire.received()
  expect(setup.wire.prompts).toHaveLength(1)
}, 20000)
