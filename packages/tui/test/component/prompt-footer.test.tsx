import { expect, test } from "bun:test"
import {
  footer,
  notFound,
  occurrences,
  sessionID,
  SLOW_SUBMIT_MS,
  stored,
  storedInfo,
  storedText,
  whileRunning,
  type HeldPrompt,
  type Rig,
} from "../fixture/prompt-submission"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { json } from "../fixture/tui-sdk"

// Sends a prompt while a turn is running, lets `step` move it along, and returns the footer row.
async function footerAfter(
  step: (rig: Rig, post: HeldPrompt) => Promise<void>,
  config: Parameters<typeof createTuiResolvedConfig>[0] = {},
) {
  const shown = { line: undefined as string | undefined }
  await whileRunning({ config }, async (rig) => {
    rig.submit("second prompt")
    await step(rig, await rig.post())
    shown.line = footer(await rig.show())
  })
  return shown.line
}

const slow = (rig: Rig) => rig.advance(SLOW_SUBMIT_MS)

// The POST gets `response`; its exact readback finds nothing stored.
const answeredThenMissing = (response: Response) => async (rig: Rig, post: HeldPrompt) => {
  await post.answer(response)
  const read = await rig.read()
  expect(read.messageID).toBe(post.sent.messageID)
  await read.answer(notFound())
}

test("a prompt still sending shows two spaces after esc interrupt", async () => {
  expect(await footerAfter(slow)).toMatch(/esc interrupt {2}\S+ Submitting prompt/)
})

test("a rejected prompt's notice shows two spaces after esc interrupt", async () => {
  const line = await footerAfter(
    answeredThenMissing(json({ name: "UnknownError", data: { message: "database is locked" } }, { status: 500 })),
  )
  expect(line).toMatch(/esc interrupt {2}Not sent \(database is locked\)/)
})

test("an unconfirmed prompt's notice shows two spaces after esc interrupt", async () => {
  const line = await footerAfter(answeredThenMissing(new Response("bad gateway", { status: 502 })))
  expect(line).toMatch(/esc interrupt {2}Prompt may not have been received/)
})

test("a running turn shows the sliding scanner by default", async () => {
  expect(await footerAfter(slow)).toMatch(/^ +[■⬝]{8} +esc interrupt/)
})

test("busy_indicator spinner shows one spinner cell instead of the scanner", async () => {
  const line = await footerAfter(slow, { busy_indicator: "spinner" })
  expect(line).toMatch(/^ +[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] +esc interrupt/)
  expect(line).not.toMatch(/[■⬝]/)
})

test("a prompt whose text part arrives before its message clears the submit footer once both are synced", async () => {
  const text = "theta part first prompt"
  await whileRunning({}, async (rig) => {
    rig.submit(text)
    const post = await rig.post()
    await rig.advance(SLOW_SUBMIT_MS)
    expect(footer(await rig.show())).toContain("Submitting prompt")

    // A part with no message yet draws no row, so the prompt is still submitting.
    await rig.emit({
      id: "evt_part",
      type: "message.part.updated",
      properties: { sessionID, part: storedText(post.sent), time: 1 },
    })
    const partOnly = await rig.show()
    expect(partOnly).toContain("SUBMITTING")
    expect(footer(partOnly)).toContain("Submitting prompt")
    expect(occurrences(partOnly, text)).toBe(1)

    await rig.emit({ id: "evt_info", type: "message.updated", properties: { sessionID, info: storedInfo(post.sent) } })
    const synced = await rig.show()
    expect(footer(synced)).toContain("esc interrupt")
    expect(synced).not.toContain("Submitting prompt")
    expect(synced).not.toContain("SUBMITTING")
    expect(occurrences(synced, text)).toBe(1)

    // Already drawn from the stream, it is not read back when its POST succeeds.
    await post.answer(json({}))
    expect(occurrences(await rig.show(), text)).toBe(1)
    expect(rig.lookups).toEqual([])
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a prompt found stored when its session loads clears the submit footer while its POST is still open", async () => {
  const text = "beta hydrated prompt"
  await whileRunning({ home: true, hydrate: true }, async (rig) => {
    rig.submit(text)
    const [post, load] = await Promise.all([rig.post(), rig.history()])
    await load.answer(json([stored(post.sent)]))
    // Past the slow deadline the footer would say it is submitting, had the load not settled it.
    await rig.advance(SLOW_SUBMIT_MS)
    const frame = await rig.show()
    expect(footer(frame)).toContain("esc interrupt")
    expect(frame).not.toContain("Submitting prompt")
    expect(frame).not.toContain("SUBMITTING")
    expect(occurrences(frame, text)).toBe(1)
    expect(rig.lookups).toEqual([])
    expect(rig.prompts).toHaveLength(1)
  })
})
