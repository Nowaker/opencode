/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { MouseButton } from "@opentui/core"
import { testRender } from "@opentui/solid"
import type { Part } from "@opencode-ai/sdk/v2"
import { onMount } from "solid-js"
import { TuiConfigProvider } from "../../../src/config"
import { ClipboardProvider } from "../../../src/context/clipboard"
import { KVProvider } from "../../../src/context/kv"
import { ThemeProvider } from "../../../src/context/theme"
import {
  machineDelivery,
  messageProvenance,
  provenanceExpanded,
  provenanceExpansion,
  setProvenance,
  toggleAllProvenance,
  vibetermHead,
  VibetermSection,
  type VibetermHead,
} from "../../../src/routes/session/provenance"
import { ToastProvider } from "../../../src/ui/toast"
import { parseProvenanceBlock } from "../../../src/util/vibeterm-provenance"
import { tmpdir } from "../../fixture/fixture"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"

const block = [
  "[vibeterm_metadata]",
  "call: vibeterm_prompt_session",
  "sent_at_local: 2026-10-19T03:58:07-05:00",
  "records:",
  "- id: one",
  "  at: first",
  "[/vibeterm_metadata]",
].join("\n")
const compactBlock = "[vibeterm_metadata]\ncall: vibeterm_prompt_session\n[/vibeterm_metadata]"
const compact = `${compactBlock}\n\n---\n\nbody`

function textPart(id: string, text: string, metadata?: unknown) {
  return { id, sessionID: "ses_x", messageID: "msg_x", type: "text", text, metadata } as Part
}
const record = (modelText = compact, displayText?: string, full = block) => ({
  vibeterm: {
    schema: 1,
    provenance: {
      block: full,
      entries: parseProvenanceBlock(full),
      modelText,
      ...(displayText ? { displayText } : {}),
    },
  },
})

test("messageProvenance keeps only text parts with a valid record and a leading compact block", () => {
  const views = messageProvenance([
    textPart("prt_a", compact, record()),
    textPart("prt_b", compact),
    textPart("prt_c", compact, { vibeterm: { schema: 2, provenance: record().vibeterm.provenance } }),
    textPart("prt_d", "edited", record()),
    { ...textPart("prt_e", compact, record()), synthetic: true } as Part,
  ])
  expect(views.map((view) => view.id)).toEqual(["prt_a"])
  expect(views[0].fullText).toBe(`${block}\n\n---\n\nbody`)
})

test("expansion: one section at a time, the session-wide toggle resets them", () => {
  setProvenance("prt_1", true)
  expect(provenanceExpanded("prt_1")).toBe(true)
  expect(provenanceExpanded("prt_2")).toBe(false)
  toggleAllProvenance()
  expect(provenanceExpanded("prt_2")).toBe(true)
  setProvenance("prt_2", false)
  expect(provenanceExpanded("prt_2")).toBe(false)
  toggleAllProvenance()
  expect(provenanceExpanded("prt_1")).toBe(false)
  expect(provenanceExpanded("prt_2")).toBe(false)
})

test("vibetermHead splits the compact fields from the body and reads the stored record", () => {
  expect(vibetermHead([textPart("prt_a", compact, record())])).toEqual({
    id: "prt_a",
    head: "[vibeterm_metadata]\ncall: vibeterm_prompt_session\n[/vibeterm_metadata]",
    lead: "body",
    fields: "call: vibeterm_prompt_session",
    body: "body",
    full: {
      head: block,
      fields: block.split("\n").slice(1, -1).join("\n"),
      count: 3,
      body: undefined,
    },
  })
})

test("vibetermHead without a stored record, with a stale one, and without a block", () => {
  expect(vibetermHead([textPart("prt_a", compact)])?.full).toBeUndefined()
  expect(vibetermHead([textPart("prt_a", `${compact} edited`, record())])).toMatchObject({ body: "body edited", full: undefined })
  expect(vibetermHead([textPart("prt_a", "plain prompt", record("plain prompt"))])).toBeUndefined()
  expect(vibetermHead([textPart("prt_a", ` ${compact}`)])).toBeUndefined()
})

test("vibetermHead folds several leading blocks into one section and keeps later text parts in the body", () => {
  const text = "[vibeterm_metadata]\nprofile_override: p\n[/vibeterm_metadata]\n\n" + compact
  const found = vibetermHead([
    textPart("prt_a", text),
    { ...textPart("prt_s", "synthetic"), synthetic: true } as Part,
    textPart("prt_b", "second part"),
  ])
  expect(found).toMatchObject({ fields: "profile_override: p\ncall: vibeterm_prompt_session", body: "body\n\nsecond part" })
})

test("vibetermHead keeps the full body a record carries when it differs from what the model saw", () => {
  const found = vibetermHead([textPart("prt_a", compact, record(compact, `${block}\n\n---\n\nthe whole question`))])
  expect(found?.full?.body).toBe("the whole question")
  const crlf = compact.replaceAll("\n", "\r\n") + "\r\nsecond line"
  const same = vibetermHead([textPart("prt_b", crlf, record(crlf, `${block}\n\n---\n\nbody\nsecond line`))])
  expect(same?.full).toMatchObject({ head: block, body: undefined })
})

async function render(root: string, head: VibetermHead) {
  const state = path.join(root, "state")
  await mkdir(state, { recursive: true })
  await Bun.write(path.join(state, "kv.json"), "{}")
  const copied: string[] = []
  const receipts: ((text: string) => void)[] = []
  const mounted = Promise.withResolvers<void>()
  let below = 0
  // The providers draw their children only once the stored state and theme loaded; this mounts last.
  function Mounted() {
    onMount(() => mounted.resolve())
    return null
  }
  const write = async (text: string) => {
    copied.push(text)
    receipts.splice(0).forEach((receive) => receive(text))
  }
  const app = await testRender(
    () => (
      <TestTuiContexts paths={{ state }}>
        <TuiConfigProvider config={createTuiResolvedConfig()}>
          <KVProvider>
            <ThemeProvider mode="dark">
              <ToastProvider>
                <ClipboardProvider value={{ write }}>
                  <box>
                    <VibetermSection head={head}>
                      <text>{head.full?.body ?? ""}</text>
                    </VibetermSection>
                    <box onMouseUp={() => below++}>
                      <text>agent section</text>
                    </box>
                    <Mounted />
                  </box>
                </ClipboardProvider>
              </ToastProvider>
            </ThemeProvider>
          </KVProvider>
        </TuiConfigProvider>
      </TestTuiContexts>
    ),
    { width: 80, height: 20 },
  )
  await mounted.promise
  // State changes land synchronously; a frame is final once a render draws what the one before it drew.
  const frame = async () => {
    let last = ""
    for (let pass = 0; pass < 5; pass++) {
      await app.renderOnce()
      const next = app.captureCharFrame()
      if (next === last)
        return next
          .split("\n")
          .map((line) => line.trimEnd())
          .filter((line) => line.length > 0)
      last = next
    }
    throw new Error(`the frame never settled:\n${last}`)
  }
  // Mouse input is dispatched as it is written, so a click has been handled once it resolves.
  const click = (x: number, y: number, button?: Parameters<typeof app.mockMouse.click>[2]) =>
    app.mockMouse.click(x, y, button, { delayMs: 0 })
  // Resolves with the next text written to the clipboard; take it before the action that copies.
  const nextCopy = () => new Promise<string>((resolve) => receipts.push(resolve))
  return { app, frame, click, nextCopy, copied, below: () => below }
}

test("renders the compact fields without tags; a click anywhere in the section opens the full record", async () => {
  await using tmp = await tmpdir()
  const view = await render(tmp.path, vibetermHead([textPart("prt_render", compact, record())])!)
  try {
    const closed = [
      "┃",
      "┃  call: vibeterm_prompt_session",
      "┃  ▸ 3 fields in the full record · Click to expand",
      "┃",
      "agent section",
    ]
    expect(await view.frame()).toEqual(closed)
    // Row 0 is the section's top padding: a click there still belongs to the section.
    await view.click(30, 0)
    expect(await view.frame()).toEqual([
      "┃",
      "┃  call: vibeterm_prompt_session",
      "┃  sent_at_local: 2026-10-19T03:58:07-05:00",
      "┃  records:",
      "┃  - id: one",
      "┃    at: first",
      "┃  ▾ Click to collapse",
      "┃",
      "agent section",
    ])
    // Row 7 is the bottom padding, right above the agent section.
    await view.click(30, 7)
    expect(await view.frame()).toEqual(closed)
    expect(view.below()).toBe(0)
    const copy = view.nextCopy()
    await view.click(5, 1, MouseButton.RIGHT)
    expect(await copy).toBe(block)
    expect(view.copied).toEqual([block])
    expect(view.below()).toBe(0)
    await view.click(2, 4)
    expect(view.below()).toBe(1)
  } finally {
    view.app.renderer.destroy()
  }
})

test("a section without a stored record shows the compact fields and does not expand", async () => {
  await using tmp = await tmpdir()
  const view = await render(tmp.path, vibetermHead([textPart("prt_plain", compact)])!)
  try {
    const before = await view.frame()
    expect(before).toEqual(["┃", "┃  call: vibeterm_prompt_session", "┃", "agent section"])
    await view.click(10, 1)
    expect(await view.frame()).toEqual(before)
    expect(view.below()).toBe(0)
  } finally {
    view.app.renderer.destroy()
  }
})

test("a stored record that shows nothing more offers no expander, yet a right click copies its blocks", async () => {
  const profileBlock = "[vibeterm_metadata]\nprofile_override: p\n[/vibeterm_metadata]"
  const stacked = `${profileBlock}\n\n${compact}`
  const cases = [
    {
      head: vibetermHead([textPart("prt_same", compact, record(compact, undefined, compactBlock))])!,
      lines: ["┃", "┃  call: vibeterm_prompt_session", "┃", "agent section"],
      copied: compactBlock,
    },
    {
      head: vibetermHead([textPart("prt_stacked", stacked, record(stacked, undefined, profileBlock))])!,
      lines: ["┃", "┃  profile_override: p", "┃  call: vibeterm_prompt_session", "┃", "agent section"],
      copied: `${profileBlock}\n\n${compactBlock}`,
    },
  ]
  for (const item of cases) {
    expect(item.head.full).toBeDefined()
    await using tmp = await tmpdir()
    const view = await render(tmp.path, item.head)
    try {
      expect(await view.frame()).toEqual(item.lines)
      await view.click(10, 1)
      expect(await view.frame()).toEqual(item.lines)
      toggleAllProvenance()
      expect(await view.frame()).toEqual(item.lines)
      expect(view.below()).toBe(0)
      const copy = view.nextCopy()
      await view.click(5, 1, MouseButton.RIGHT)
      expect(await copy).toBe(item.copied)
      expect(view.copied).toEqual([item.copied])
    } finally {
      toggleAllProvenance()
      view.app.renderer.destroy()
    }
  }
})

test("a record that adds nested detail under the same fields still expands", async () => {
  const short = "[vibeterm_metadata]\ncall: vibeterm_prompt_session\nrecords:\n- id: one\n[/vibeterm_metadata]"
  const long = "[vibeterm_metadata]\ncall: vibeterm_prompt_session\nrecords:\n- id: one\n  at: first\n[/vibeterm_metadata]"
  const text = `${short}\n\n---\n\nbody`
  await using tmp = await tmpdir()
  const view = await render(tmp.path, vibetermHead([textPart("prt_nested", text, record(text, undefined, long))])!)
  try {
    expect(await view.frame()).toEqual([
      "┃",
      "┃  call: vibeterm_prompt_session",
      "┃  records:",
      "┃  - id: one",
      "┃  ▸ 2 fields in the full record · Click to expand",
      "┃",
      "agent section",
    ])
    await view.click(30, 0)
    expect(await view.frame()).toEqual([
      "┃",
      "┃  call: vibeterm_prompt_session",
      "┃  records:",
      "┃  - id: one",
      "┃    at: first",
      "┃  ▾ Click to collapse",
      "┃",
      "agent section",
    ])
  } finally {
    view.app.renderer.destroy()
  }
})

const queueBlock = (origin = true) =>
  [
    "[vibeterm_metadata]",
    "call: vibeterm_api_queue_prompt",
    "delivery_id: dlv_000000000001S54TgyMsmPz5KZ",
    ...(origin ? ["vibeterm: m4max"] : []),
    "[/vibeterm_metadata]",
  ].join("\n")
const queued = (origin = true, body = "testing c-s-enter") => `${queueBlock(origin)}\n\n---\n\n${body}`

test("a prompt queued through vibeterm-api shows no fields until opened, bound to its record or not", () => {
  const fields = queueBlock().split("\n").slice(1, -1).join("\n")
  for (const body of ['> "quoted" reply\nsecond line', "\n \t\n---\nkept as typed  \n"]) {
    for (const head of [
      vibetermHead([textPart("prt_q", queued(true, body))])!,
      vibetermHead([textPart("prt_q", queued(true, body), record(queued(true, body), undefined, queueBlock()))])!,
    ]) {
      expect(head).toEqual({
        id: "prt_q",
        head: queueBlock(),
        lead: body,
        fields: "",
        body,
        full: { head: queueBlock(), fields, count: 3, body: undefined },
      })
      expect(provenanceExpansion(head)).toBe(head.full)
      expect(machineDelivery(head)).toBe(false)
    }
  }
  expect(vibetermHead([textPart("prt_old", queued(false))])?.full?.count).toBe(2)
})

test("a queued prompt's section shows only its expander, and opens to every field", async () => {
  const cases = [
    { origin: true, record: false, count: 3 },
    { origin: true, record: true, count: 3 },
    { origin: false, record: false, count: 2 },
  ]
  for (const item of cases) {
    const text = queued(item.origin)
    const block = queueBlock(item.origin)
    await using tmp = await tmpdir()
    const view = await render(
      tmp.path,
      vibetermHead([textPart(`prt_queue_${item.count}_${item.record}`, text, item.record ? record(text, undefined, block) : undefined)])!,
    )
    try {
      const closed = ["┃", `┃  ▸ ${item.count} fields in the full record · Click to expand`, "┃", "agent section"]
      expect(await view.frame()).toEqual(closed)
      await view.click(30, 0)
      expect(await view.frame()).toEqual([
        "┃",
        ...block.split("\n").slice(1, -1).map((line) => `┃  ${line}`),
        "┃  ▾ Click to collapse",
        "┃",
        "agent section",
      ])
      await view.click(30, 0)
      expect(await view.frame()).toEqual(closed)
      expect(view.below()).toBe(0)
      const copy = view.nextCopy()
      await view.click(5, 1, MouseButton.RIGHT)
      expect(await copy).toBe(block)
    } finally {
      view.app.renderer.destroy()
    }
  }
})

test("a record whose only difference is the delivered body still expands to show it", async () => {
  await using tmp = await tmpdir()
  const head = vibetermHead([
    textPart("prt_body", compact, record(compact, `${compactBlock}\n\n---\n\nthe whole question`, compactBlock)),
  ])!
  const view = await render(tmp.path, head)
  try {
    expect(await view.frame()).toContain("┃  ▸ 1 field in the full record · Click to expand")
    await view.click(30, 0)
    const open = await view.frame()
    expect(open).toContain("┃  Full message as delivered")
    expect(open).toContain("┃  the whole question")
    expect(open).toContain("┃  ▾ Click to collapse")
    const copy = view.nextCopy()
    await view.click(5, 1, MouseButton.RIGHT)
    expect(await copy).toBe(compactBlock)
    expect(view.copied).toEqual([compactBlock])
  } finally {
    view.app.renderer.destroy()
  }
})
