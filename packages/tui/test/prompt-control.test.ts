import { describe, expect, test } from "bun:test"
import type { TuiComposerCaret, TuiPromptInfo, TuiPromptRef } from "@opencode-ai/plugin/tui"
import { createPromptControl, type PromptSend } from "../src/plugin/prompt-control"

function fixture() {
  let revision = 0
  let current: TuiPromptInfo = { input: "", parts: [], mode: "normal" }
  let submits = 0
  let takeOptions: (() => unknown) | undefined
  const submittedOptions: unknown[] = []
  const flags: { dialog: boolean; ready: boolean; sessionID: string | null; held?: { disabled: boolean } } = { dialog: false, ready: true, sessionID: null }
  const handoff: { visible: boolean; disabled: boolean; ready: boolean; popup?: boolean } = { visible: true, disabled: false, ready: true }
  const ref: TuiPromptRef = {
    focused: true,
    get current() { return current },
    get handoff() { return { revision, ...handoff, presetPromptOptions: (take: () => unknown) => { takeOptions = take }, submit: () => { submits++; submittedOptions.push(takeOptions?.()) } } },
    set(prompt) { current = prompt; revision++ },
    reset() {}, blur() {}, focus() {},
    submit() { submits++ },
  }
  let active: TuiPromptRef | undefined = ref
  const sent: Parameters<PromptSend>[0][] = []
  const send: PromptSend = (request) => (sent.push(request), { status: "submitted", messageID: request.messageID, partID: request.partID })
  const control = createPromptControl(() => active, () => flags, undefined, send)
  return { control, ref, flags, handoff, sent, submittedOptions, bind: (next?: TuiPromptRef) => { active = next }, edit: (text: string) => ref.set({ input: text, parts: [] }), settle: () => { revision++ }, submits: () => submits }
}

describe("prompt compare and set", () => {
  test("presets options for one submit without carrying them to a different draft or session", () => {
    const f = fixture()
    const promptOptions = { priority: "P2", autoSwitch: "inherit", autoReturn: "off" } as const
    expect(f.control.snapshot().acceptsPromptOptions).toBe(true)
    const replace = (correlationId: string) => f.control.replace({ ...f.control.snapshot(), correlationId, text: "incoming", promptOptions })
    const submit = (correlationId: string) => f.control.submit({ ...f.control.snapshot(), correlationId })
    expect(replace("first").status).toBe("accepted")
    expect(submit("submit-first").status).toBe("submitted")
    expect(submit("submit-again").status).toBe("submitted")
    expect(replace("edited").status).toBe("accepted")
    f.edit("another draft")
    expect(submit("submit-edited").status).toBe("submitted")
    expect(replace("switched").status).toBe("accepted")
    f.flags.sessionID = "another-session"
    expect(submit("submit-switched").status).toBe("submitted")
    expect(f.submittedOptions).toEqual([promptOptions, undefined, undefined, undefined])
  })
  test("accepts complete Unicode and multiline input", () => {
    const f = fixture()
    const before = f.control.snapshot()
    const text = "α🙂\n\t漢字 ".repeat(10000)
    const result = f.control.replace({ ...before, correlationId: "one", text })
    expect(result.status).toBe("accepted")
    expect(result.snapshot.inputBytes).toBe(Buffer.byteLength(text))
    expect(result.snapshot.sha256).toBe(new Bun.CryptoHasher("sha256").update(text).digest("hex"))
  })

  test("accepts a guard the composer still satisfies after an edit was undone", () => {
    const f = fixture()
    const before = f.control.snapshot()
    f.edit("user edit")
    f.edit("")
    expect(f.control.replace({ ...before, correlationId: "one", text: "incoming" }).status).toBe("accepted")
  })

  test("refuses a swapped attachment that leaves the text and the count equal", () => {
    const f = fixture()
    f.ref.set({ input: "", parts: [{ type: "agent", name: "build" }] })
    const before = f.control.snapshot()
    f.ref.set({ input: "", parts: [{ type: "agent", name: "plan" }] })
    const result = f.control.replace({ ...before, correlationId: "one", text: "incoming" })
    expect(result.status).toBe("conflict")
    expect(result.snapshot.parts).toBe(before.parts)
  })

  test("retries an accepted operation without overwriting later user edits", () => {
    const f = fixture()
    const request = { ...f.control.snapshot(), correlationId: "one", text: "incoming" }
    const receipt = f.control.replace(request)
    expect(f.control.replace(request)).toEqual(receipt)
    f.edit("real user edit")
    expect(f.control.replace(request).status).toBe("conflict")
  })

  test("retries after the write's own settle advances the revision", () => {
    const f = fixture()
    const request = { ...f.control.snapshot(), correlationId: "one", text: "incoming" }
    const receipt = f.control.replace(request)
    f.settle()
    expect(f.control.replace(request)).toEqual(receipt)
  })

  test("submits a receipt once across duplicate requests", () => {
    const f = fixture()
    const accepted = f.control.replace({ ...f.control.snapshot(), correlationId: "one", text: "incoming" })
    const request = { ...accepted.snapshot, correlationId: "submit-one" }
    expect(f.control.submit(request).status).toBe("submitted")
    expect(f.control.submit(request).status).toBe("submitted")
    expect(f.submits()).toBe(1)
  })

  test("rejects attachment changes even when text is equal", () => {
    const f = fixture()
    const before = f.control.snapshot()
    f.ref.set({ input: "", parts: [{ type: "agent", name: "build" }] })
    expect(f.control.replace({ ...before, correlationId: "one", text: "incoming" }).status).toBe("conflict")
    expect(f.control.snapshot().parts).toBe(1)
  })

  test("rejects the old generation after the active composer is replaced", () => {
    const f = fixture()
    const before = f.control.snapshot()
    f.bind({ ...f.ref })
    expect(f.control.replace({ ...before, correlationId: "one", text: "incoming" }).status).toBe("conflict")
  })

  test("reports an unsupported custom ref without replacing it", () => {
    const f = fixture()
    f.bind({ ...f.ref, handoff: undefined })
    const before = f.control.snapshot()
    expect(before.reason).toBe("unsupported")
    expect(f.control.replace({ ...before, correlationId: "one", text: "incoming" }).status).toBe("not-ready")
  })

  test("omits busy evidence when the host has no composer seal", () => {
    const f = fixture()
    f.bind({ ...f.ref, handoff: { ...f.handoff, revision: 0, busy: true } })
    expect(f.control.snapshot()).not.toHaveProperty("busy")
  })

  test.each(["dialog", "disabled", "hidden", "shell", "syncing"] as const)("refuses mutation while %s", (reason) => {
    const f = fixture()
    if (reason === "dialog") f.flags.dialog = true
    if (reason === "disabled") f.handoff.disabled = true
    if (reason === "hidden") f.handoff.visible = false
    if (reason === "shell") f.ref.set({ input: "", parts: [], mode: "shell" })
    if (reason === "syncing") f.flags.ready = false
    const before = f.control.snapshot()
    expect(before.reason).toBe(reason)
    expect(f.control.replace({ ...before, correlationId: "one", text: "incoming" }).status).toBe("not-ready")
  })

  test("submits past an open completion popup, but not past anything else in the way", () => {
    const submit = (change: (f: ReturnType<typeof fixture>) => void) => {
      const f = fixture()
      f.edit("see @foo")
      Object.assign(f.handoff, { ready: false, popup: true })
      change(f)
      const before = f.control.snapshot()
      expect(before.ready).toBe(false)
      expect(f.control.replace({ ...before, correlationId: "replace", text: "other" }).status).toBe("not-ready")
      return [f.control.submit({ ...before, correlationId: "submit" }).status, f.submits()]
    }
    expect(submit(() => {})).toEqual(["submitted", 1])
    expect(submit((f) => { f.handoff.popup = false })).toEqual(["not-ready", 0])
    expect(submit((f) => { f.flags.ready = false })).toEqual(["not-ready", 0])
    expect(submit((f) => { f.flags.dialog = true })).toEqual(["not-ready", 0])
    expect(submit((f) => { f.handoff.disabled = true })).toEqual(["not-ready", 0])
    expect(submit((f) => { f.ref.set({ input: "see @foo", parts: [], mode: "shell" }) })).toEqual(["not-ready", 0])
  })

  test("reports syncing rather than a dialog or shell mode that would hide it", () => {
    const f = fixture()
    f.flags.dialog = true
    f.ref.set({ input: "", parts: [], mode: "shell" })
    expect(f.control.snapshot().reason).toBe("dialog")
    f.flags.ready = false
    expect(f.control.snapshot().reason).toBe("syncing")
    f.flags.dialog = false
    expect(f.control.snapshot().reason).toBe("syncing")
  })

  test("restores text in shell mode and accepts only a shell readback", () => {
    const f = fixture()
    expect(f.control.replacesMode).toBe(true)
    const result = f.control.replace({ ...f.control.snapshot(), correlationId: "one", text: "ls -la", mode: "shell" })
    expect(result.status).toBe("accepted")
    expect(result.snapshot.mode).toBe("shell")
    expect(f.ref.current).toEqual({ input: "ls -la", parts: [], mode: "shell" })
    const normal = fixture()
    normal.bind({ ...normal.ref, set: (prompt) => normal.ref.set({ ...prompt, mode: "normal" }) })
    expect(normal.control.replace({ ...normal.control.snapshot(), correlationId: "one", text: "ls", mode: "shell" }).status).toBe("mismatch")
  })

  test("reads back the choices held in the composer's prompt-options control", () => {
    const f = fixture()
    const promptOptions = { priority: "P0", autoSwitch: "off" } as const
    f.ref.set({ input: "ship it", parts: [], promptOptions })
    expect(f.control.read().promptOptions).toEqual(promptOptions)
    f.ref.set({ input: "ship it", parts: [] })
    expect("promptOptions" in f.control.read()).toBe(false)
  })

  test("leaves a shell composer in shell mode rather than converting it", () => {
    const f = fixture()
    f.ref.set({ input: "rm -rf build", parts: [], mode: "shell" })
    const before = f.control.snapshot()
    expect(f.control.replace({ ...before, correlationId: "one", text: "incoming" }).status).toBe("not-ready")
    expect(f.ref.current).toEqual({ input: "rm -rf build", parts: [], mode: "shell" })
  })

  test("reports unmounted and refuses mutation", () => {
    const f = fixture()
    f.bind()
    const before = f.control.snapshot()
    expect(before.reason).toBe("unmounted")
    expect(f.control.replace({ ...before, correlationId: "one", text: "incoming" }).status).toBe("not-ready")
  })

  test("does not accept a setter that truncates text", () => {
    const f = fixture()
    f.bind({ ...f.ref, set: () => f.edit("tail") })
    const before = f.control.snapshot()
    expect(f.control.replace({ ...before, correlationId: "one", text: "required-prefix tail" }).status).toBe("mismatch")
  })

  test("reads the text and parts it guards, with the revision that moved", () => {
const f = fixture()
const paste = { type: "text" as const, text: "line one\nline two", source: { text: { start: 4, end: 21, value: "[Pasted ~2 lines]" } } }
f.ref.set({ input: "see [Pasted ~2 lines]\nand", parts: [paste] })
expect(f.control.read()).toEqual({
generation: f.control.snapshot().generation, revision: 1, ready: true, reason: "ready", sessionID: null,
mode: "normal", input: "see [Pasted ~2 lines]\nand", parts: [paste], caret: null,
})
f.edit("")
expect(f.control.read().revision).toBe(2)
f.bind()
expect(f.control.read()).toMatchObject({ reason: "unmounted", input: "", parts: [] })
})

test("restores parts with the text and accepts only their exact readback", () => {
const f = fixture()
const paste = { type: "text" as const, text: "body", source: { text: { start: 0, end: 10, value: "[Pasted 1]" } } }
const result = f.control.replace({ ...f.control.snapshot(), correlationId: "one", text: "[Pasted 1] tail", promptParts: [paste] })
expect(result.status).toBe("accepted")
expect(f.ref.current).toEqual({ input: "[Pasted 1] tail", parts: [paste] })
expect(result.snapshot.partsSha256).toBe(new Bun.CryptoHasher("sha256").update(JSON.stringify([paste])).digest("hex"))
const lossy = fixture()
lossy.bind({
...lossy.ref,
get current() { return lossy.ref.current },
set: (prompt) => lossy.ref.set({ ...prompt, parts: [] }),
})
const refused = lossy.control.replace({ ...lossy.control.snapshot(), correlationId: "one", text: "[Pasted 1]", promptParts: [paste] })
expect(refused.status).toBe("mismatch")
expect(lossy.ref.current.input).toBe("[Pasted 1]")
})

  test("rejects correlation reuse with different contents", () => {
    const f = fixture()
    f.control.replace({ ...f.control.snapshot(), correlationId: "one", text: "first" })
    expect(f.control.replace({ ...f.control.snapshot(), correlationId: "one", text: "second" }).status).toBe("conflict")
  })

  test("reads the caret without counting a caret move as a revision", () => {
    const f = caretFixture()
    f.ref.set({ input: "first\nsecond", parts: [] })
    const revision = f.control.read().revision
    f.move({ offset: 3, selection: { start: 3, end: 8 } })
    expect(f.control.read()).toMatchObject({ revision, caret: { offset: 3, selection: { start: 3, end: 8 } } })
  })

  test("places a requested caret after the text is written, and leaves the default end alone", () => {
    const f = caretFixture()
    expect(f.control.replace({ ...f.control.snapshot(), correlationId: "one", text: "above\nbelow", caret: { offset: 6 } }).status).toBe("accepted")
    expect(f.placed()).toEqual([{ text: "above\nbelow", caret: { offset: 6 } }])
    expect(f.control.replace({ ...f.control.snapshot(), correlationId: "two", text: "plain" }).status).toBe("accepted")
    expect(f.placed()).toHaveLength(1)
  })

  test("refuses a reused correlation that asks for a different caret", () => {
    const f = caretFixture()
    const request = { ...f.control.snapshot(), correlationId: "one", text: "above\nbelow", caret: { offset: 6 } }
    const receipt = f.control.replace(request)
    expect(f.control.replace(request)).toEqual(receipt)
    expect(f.control.replace({ ...request, caret: { offset: 2 } }).status).toBe("conflict")
    expect(f.placed()).toHaveLength(1)
  })
})

describe("prompt delivery past the composer", () => {
  const request = { sessionID: "ses_shown", text: "[vibeterm_metadata]\nfrom another session", messageID: "msg_a", partID: "prt_a" }

  test("sends with a dialog open and the composer in shell mode, touching neither", () => {
    const f = fixture()
    f.flags.sessionID = "ses_shown"
    f.flags.dialog = true
    f.ref.set({ input: "!half a command", parts: [], mode: "shell" })
    const before = f.control.read()
    expect(f.control.deliver(request)).toEqual({ status: "submitted", messageID: "msg_a", partID: "prt_a" })
    expect(f.sent).toEqual([request])
    expect(f.control.read()).toEqual(before)
    expect(f.submits()).toBe(0)
  })

  test("answers a repeated delivery with its first receipt and sends it once", () => {
    const f = fixture()
    f.flags.sessionID = "ses_shown"
    const receipt = f.control.deliver(request)
    expect(f.control.deliver(request)).toEqual(receipt)
    expect(f.control.deliver({ ...request, partID: "prt_other" })).toEqual({ status: "not-ready", reason: "invalid" })
    expect(f.sent).toHaveLength(1)
  })

  test("makes its own IDs when the caller gives none", () => {
    const f = fixture()
    f.flags.sessionID = "ses_shown"
    const receipt = f.control.deliver({ sessionID: "ses_shown", text: "hello" })
    expect(receipt).toMatchObject({ status: "submitted", messageID: expect.stringMatching(/^msg_/), partID: expect.stringMatching(/^prt_/) })
  })

  test("refuses where the composer itself could not submit, sending nothing", () => {
    const refused = (setup: (f: ReturnType<typeof fixture>) => void, req: Parameters<typeof f.control.deliver>[0] = request) => {
      const f = fixture()
      f.flags.sessionID = "ses_shown"
      setup(f)
      const result = f.control.deliver(req)
      expect(f.sent).toEqual([])
      return result
    }
    const f = fixture()
    expect(refused((f) => { f.handoff.visible = false })).toEqual({ status: "not-ready", reason: "hidden" })
    expect(refused((f) => { f.handoff.disabled = true })).toEqual({ status: "not-ready", reason: "disabled" })
    expect(refused((f) => { f.flags.ready = false })).toEqual({ status: "not-ready", reason: "syncing" })
    expect(refused((f) => { f.flags.sessionID = "ses_other" })).toEqual({ status: "not-ready", reason: "session" })
    expect(refused((f) => { f.bind(undefined) })).toEqual({ status: "not-ready", reason: "unmounted" })
    expect(refused(() => {}, { ...request, messageID: "nope" })).toEqual({ status: "not-ready", reason: "invalid" })
    expect(createPromptControl(() => f.ref, () => ({ ...f.flags, sessionID: "ses_shown" })).deliver(request))
      .toEqual({ status: "not-ready", reason: "unmounted" })
  })

  describe("while a permission or question prompt stands in for the composer", () => {
    const held = (disabled = false) => {
      const f = fixture()
      f.flags.sessionID = "ses_shown"
      f.bind(undefined)
      f.flags.held = { disabled }
      return f
    }

    test("sends, and the composer stays unmounted for everything else", () => {
      const f = held()
      expect(f.control.deliver(request)).toEqual({ status: "submitted", messageID: "msg_a", partID: "prt_a" })
      expect(f.sent).toEqual([request])
      const guard = f.control.snapshot()
      expect(guard).toMatchObject({ reason: "unmounted", ready: false, visible: false })
      expect(f.control.replace({ ...guard, correlationId: "one", text: "typed" }).status).toBe("not-ready")
      expect(f.control.submit({ ...guard, correlationId: "two" }).status).toBe("not-ready")
      expect(f.control.seal()).toEqual({ status: "refused", reason: "unmounted" })
      expect(f.submits()).toBe(0)
    })

    test("refuses what would refuse the composer itself, sending nothing", () => {
      const disabled = held(true)
      expect(disabled.control.deliver(request)).toEqual({ status: "not-ready", reason: "disabled" })
      const syncing = held()
      syncing.flags.ready = false
      expect(syncing.control.deliver(request)).toEqual({ status: "not-ready", reason: "syncing" })
      const other = held()
      expect(other.control.deliver({ ...request, sessionID: "ses_other" })).toEqual({ status: "not-ready", reason: "session" })
      expect([disabled, syncing, other].flatMap((f) => f.sent)).toEqual([])
    })
  })

  describe("metadata", () => {
    const metadata = { vibeterm: { schema: 1, provenance: { block: "[vibeterm_metadata]\n[/vibeterm_metadata]", n: [1, null, true] } } }
    const shown = () => {
      const f = fixture()
      f.flags.sessionID = "ses_shown"
      return f
    }

    test("passes a copy on with the delivery, and none when absent", () => {
      const f = shown()
      expect(f.control.deliveryMetadata).toBe(true)
      const given = structuredClone(metadata)
      f.control.deliver({ ...request, metadata: given })
      given.vibeterm.schema = 2
      f.control.deliver({ ...request, messageID: "msg_b", partID: "prt_b" })
      expect(f.sent).toEqual([{ ...request, metadata }, { ...request, messageID: "msg_b", partID: "prt_b" }])
      expect("metadata" in f.sent[1]).toBe(false)
    })

    test("refuses metadata that is not a plain JSON object, sending nothing", () => {
      const cyclic: Record<string, unknown> = {}
      cyclic.self = cyclic
      const shared = { a: 1 }
      for (const bad of [[], "x", 1, null, new Date(), new Map(), { a: undefined }, { a: Number.NaN }, { a: () => 1 }, { a: 1n }, { a: new Date() }, cyclic]) {
        const f = shown()
        expect(f.control.deliver({ ...request, metadata: bad as Record<string, unknown> })).toEqual({ status: "not-ready", reason: "invalid" })
        expect(f.sent).toEqual([])
      }
      const f = shown()
      expect(f.control.deliver({ ...request, metadata: { x: shared, y: shared, z: Object.create(null) } }).status).toBe("submitted")
    })

    test("a repeat returns the first receipt only with the same metadata, whatever its key order", () => {
      const f = shown()
      const receipt = f.control.deliver({ ...request, metadata: { a: 1, b: { c: 2, d: 3 } } })
      expect(f.control.deliver({ ...request, metadata: { b: { d: 3, c: 2 }, a: 1 } })).toEqual(receipt)
      expect(f.control.deliver({ ...request, metadata: { a: 2, b: { c: 2, d: 3 } } })).toEqual({ status: "not-ready", reason: "invalid" })
      expect(f.control.deliver(request)).toEqual({ status: "not-ready", reason: "invalid" })
      expect(f.sent).toHaveLength(1)
      const plain = shown()
      const first = plain.control.deliver(request)
      expect(plain.control.deliver({ ...request, metadata: {} })).toEqual({ status: "not-ready", reason: "invalid" })
      expect(plain.control.deliver(request)).toEqual(first)
    })
  })
})

function caretFixture() {
  const f = fixture()
  let caret: TuiComposerCaret = { offset: 0 }
  const placed: { text: string; caret: TuiComposerCaret }[] = []
  const handoff = () => f.ref.handoff!
  f.bind({
    ...f.ref,
    get current() { return f.ref.current },
    set: (prompt) => f.ref.set(prompt),
    get handoff() {
      return {
        ...handoff(),
        caret: () => caret,
        place: (next: TuiComposerCaret) => { placed.push({ text: f.ref.current.input, caret: next }); caret = next },
      }
    },
  })
  return { ...f, move: (next: TuiComposerCaret) => { caret = next }, placed: () => placed }
}
