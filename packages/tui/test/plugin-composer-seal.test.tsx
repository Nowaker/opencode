import assert from "node:assert/strict"
import { beforeEach, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import type { ComposerSealResult } from "@opencode/plugin/tui/context"
import { takeDraft } from "../src/component/prompt/draft-stash"
import { draftText, mountCatalogSubmit } from "./fixture/catalog-submit"
import { composerEditor, mountComposer } from "./fixture/composer"
import { directory, json } from "./fixture/tui-client"

const sessionID = "ses_observation_a"
type Setup = Pick<Awaited<ReturnType<typeof mountComposer>>, "composer" | "waitFor">
type Sealed = Extract<ComposerSealResult, { status: "sealed" }>

beforeEach(() => takeDraft(undefined))

const ready = (setup: Setup) => setup.waitFor(() => setup.composer.current().status === "ready", { maxPasses: 200 })
const text = (setup: Setup) => {
  const value = setup.composer.current()
  return value.status === "ready" ? value.draft.text : undefined
}
const attempt = (setup: Setup, onInput?: () => void): ComposerSealResult => {
  assert.ok(setup.composer.seal, "the host offers a seal")
  return setup.composer.seal(onInput)
}
const seal = (setup: Setup): Sealed => {
  const result = attempt(setup)
  assert.equal(result.status, "sealed")
  return result
}

const form = {
  id: "frm_seal",
  sessionID,
  title: "Pending question",
  fields: [{ key: "answer", type: "string", title: "Question answer" }],
}
const withForm = (value: object = form) =>
  mountComposer({
    args: { sessionID },
    fetch: (url) => (url.pathname === `/api/session/${sessionID}/form` ? json({ data: [value] }) : undefined),
  })

test("a sealed composer takes no key or paste, and gets them in order once released", async () => {
  await using setup = await mountComposer()
  await ready(setup)
  await setup.mockInput.typeText("before ")
  let noticed = 0
  const held = attempt(setup, () => noticed++)
  assert.equal(held.status, "sealed")
  expect(held.observation).toMatchObject({ status: "ready", sessionID: null, draft: { text: "before " } })
  expect(noticed).toBe(0)
  await setup.mockInput.typeText("typed ")
  await setup.mockInput.pasteBracketedText("pasted")
  await setup.renderOnce()
  expect(text(setup)).toBe("before ")
  expect(noticed).toBe(1)

  expect(held.release()).toBe(true)
  expect(held.release()).toBe(false)
  await setup.waitFor(() => text(setup) === "before typed pasted")
  await setup.mockInput.typeText(" after")
  expect(text(setup)).toBe("before typed pasted after")
}, 20000)

test("a click changes nothing while sealed and works again afterwards", async () => {
  await using setup = await mountComposer()
  await ready(setup)
  await setup.mockInput.typeText("ABCDE")
  await setup.renderOnce()
  const editor = composerEditor(setup)
  const held = seal(setup)
  await setup.mockMouse.click(editor.x + 1, editor.y)
  expect(editor.cursorOffset).toBe(5)
  held.release()
  await setup.renderOnce()
  await setup.mockMouse.click(editor.x + 1, editor.y)
  expect(editor.cursorOffset).toBe(1)
}, 20000)

test("a paste still being read refuses the seal, which then sees its text", async () => {
  await using setup = await mountComposer()
  await ready(setup)
  const pasted = setup.mockInput.pasteBracketedText("on its way")
  expect(attempt(setup)).toEqual({ status: "refused", reason: "busy" })
  await pasted
  await setup.waitFor(() => attemptedText(setup) === "on its way")
}, 20000)

function attemptedText(setup: Setup) {
  const result = attempt(setup)
  if (result.status !== "sealed") return
  result.release()
  return result.observation.status === "ready" ? result.observation.draft.text : undefined
}

test("a prompt the server has not taken yet refuses the seal", async () => {
  await using setup = await mountCatalogSubmit({ gate: "metadata", holdPrompt: true, rejectPrompt: true })
  await Promise.all([
    setup.context.data.location.agent.sync(setup.location.ref),
    setup.context.data.location.model.sync(setup.location.ref),
    setup.context.data.session.sync(sessionID),
  ])
  setup.renderer.stdin.emit("data", Buffer.from(`${draftText}\r`))
  await setup.wire.received()
  expect(setup.draft().text).toBe("")
  expect(attempt(setup)).toEqual({ status: "refused", reason: "busy" })
  setup.wire.answerPrompt()
  await setup.waitFor(() => setup.draft().text === draftText)
  await setup.waitFor(() => attemptedText(setup) === draftText)
}, 20000)

test("text another program appends waits for the release", async () => {
  await using setup = await mountComposer()
  await ready(setup)
  const held = seal(setup)
  setup.events.emit({
    id: "evt_append",
    created: 1,
    type: "tui.prompt.append",
    location: { directory },
    data: { text: "appended" },
  })
  await setup.renderOnce()
  expect(text(setup)).toBe("")
  held.release()
  await setup.waitFor(() => text(setup) === "appended")
}, 20000)

test("a second seal, an open dialog and a page without a composer are refused by name", async () => {
  await using setup = await mountComposer()
  await ready(setup)
  const held = seal(setup)
  expect(attempt(setup)).toEqual({ status: "refused", reason: "sealed" })
  held.release()
  void setup.context.ui.dialog.prompt({ title: "Open dialog" })
  await setup.waitForFrame((frame) => frame.includes("Open dialog"))
  expect(attempt(setup)).toEqual({ status: "refused", reason: "dialog" })
  setup.context.ui.dialog.clear()
  setup.context.ui.router.navigate({ type: "plugin", name: "observation" })
  await setup.waitFor(() => setup.composer.current().status === "unavailable")
  expect(attempt(setup)).toEqual({ status: "refused", reason: "not-mounted" })
}, 20000)

test("a seal ends with the owner that took it, and with the TUI", async () => {
  const setup = await mountComposer()
  await ready(setup)
  const dispose = createRoot((dispose) => {
    seal(setup)
    return dispose
  })
  dispose()
  await setup.mockInput.typeText("typing works")
  expect(text(setup)).toBe("typing works")
  const held = seal(setup)
  await setup[Symbol.asyncDispose]()
  expect(held.release()).toBe(false)
  expect(attempt(setup)).toEqual({ status: "refused", reason: "disposed" })
}, 20000)

test("a question in the composer's place answers as a request, with what was typed into it", async () => {
  await using setup = await withForm()
  await setup.waitForFrame((frame) => frame.includes(form.title))
  const untouched = { kind: "form" as const, id: form.id, text: "", edited: false }
  expect(setup.composer.current()).toEqual({ status: "unavailable", reason: "request", sessionID, request: untouched })
  const held = seal(setup)
  expect(held).toMatchObject({ observation: { reason: "request", request: untouched } })
  await setup.mockInput.typeText("held ")
  expect(setup.composer.current()).toMatchObject({ request: untouched })
  held.release()
  await setup.mockInput.typeText("answer")
  await setup.waitFor(() => {
    const value = setup.changes.at(-1)
    return value?.status === "unavailable" && value.reason === "request" && value.request.text === "held answer"
  })
  expect(seal(setup).observation).toMatchObject({ request: { text: "held answer", edited: true } })
}, 20000)

test("a default answer is not typed text, and a picked option is an edit without text", async () => {
  await using setup = await withForm({
    ...form,
    // A form's state outlives its view by its id, the previous test's included.
    id: "frm_seal_defaults",
    fields: [
      { key: "name", type: "string", title: "Name", default: "preset" },
      {
        key: "kind",
        type: "string",
        title: "Kind",
        options: [
          { value: "a", label: "First" },
          { value: "b", label: "Second" },
        ],
      },
    ],
  })
  await setup.waitForFrame((frame) => frame.includes("preset"), { maxPasses: 200 })
  expect(setup.composer.current()).toMatchObject({ request: { text: "", edited: false } })
  setup.mockInput.pressTab()
  await setup.waitForFrame((frame) => frame.includes("Second"))
  expect(setup.composer.current()).toMatchObject({ request: { text: "", edited: false } })
  setup.mockInput.pressKey("2")
  await setup.waitFor(() => {
    const value = setup.composer.current()
    return value.status === "unavailable" && value.reason === "request" && value.request.edited
  })
  expect(setup.composer.current()).toMatchObject({ request: { text: "", edited: true } })
}, 20000)

test("a draft left in another tab is reported with the seal", async () => {
  await using setup = await mountComposer({ args: { sessionID }, config: { tabs: { enabled: true } } })
  await ready(setup)
  await setup.mockInput.typeText("alpha")
  setup.context.ui.router.navigate({ type: "session", sessionID: "ses_observation_b" })
  await setup.waitFor(() => {
    const value = setup.composer.current()
    return value.status === "ready" && value.sessionID === "ses_observation_b"
  })
  expect(seal(setup)).toMatchObject({ observation: { draft: { text: "" } }, otherDrafts: true })
}, 20000)

test("a permission in the composer's place answers as a request, with the rejection being written", async () => {
  await using setup = await mountComposer({ args: { sessionID } })
  await ready(setup)
  await setup.mockInput.typeText("unsent draft")
  setup.events.emit({
    id: "evt_permission",
    created: 1,
    type: "permission.asked",
    location: { directory },
    data: { id: "per_seal", sessionID, action: "bash", resources: ["pwd"], metadata: {} },
  })
  await setup.waitFor(() => setup.composer.current().status === "unavailable")
  expect(setup.composer.current()).toEqual({
    status: "unavailable",
    reason: "request",
    sessionID,
    request: { kind: "permission", id: "per_seal", text: "", edited: false },
  })
  const held = seal(setup)
  expect(held.otherDrafts).toBe(true)
  held.release()
}, 20000)
