import { expect, test } from "bun:test"
import {
  footer,
  notFound,
  occurrences,
  READBACK_LIMIT,
  READBACK_RETRY_MS,
  session,
  sessionID,
  SSE_RETRY_MS,
  stored,
  storedInfo,
  storedText,
  typed,
  whileRunning,
  type Rig,
} from "../fixture/prompt-submission"
import { json } from "../fixture/tui-sdk"

const locked = () => json({ name: "UnknownError", data: { message: "database is locked" } }, { status: 500 })
const rows = (rig: Rig, messageID: string) =>
  rig.api.state.session.messages(sessionID).filter((message) => message.id === messageID)
const partIDs = (rig: Rig, messageID: string) => rig.api.state.part(messageID).map((part) => part.id)
const messageIDs = (rig: Rig) => rig.api.state.session.messages(sessionID).map((message) => message.id)
const busy = (id: string) => ({
  id,
  type: "session.status" as const,
  properties: { sessionID, status: { type: "busy" as const } },
})
const exhausted = "ACCEPTED · TRANSCRIPT NOT LOADED"

// Submits `text` and answers its POST: the server accepted it, and its first exact readback is held.
async function accepted(rig: Rig, text: string) {
  rig.submit(text)
  const post = await rig.post()
  await post.answer(json({}))
  const read = await rig.read()
  expect(read.messageID).toBe(post.sent.messageID)
  const frame = await rig.show()
  expect(frame).toContain("ACCEPTED")
  expect(frame).not.toContain("SUBMITTING")
  expect(occurrences(frame, text)).toBe(1)
  return { sent: post.sent, read }
}

test("a submitted prompt shows once as SUBMITTING until its stored text part replaces it with the stored row", async () => {
  const text = "alpha preview prompt"
  await whileRunning({}, async (rig) => {
    rig.submit(text)
    const sent = (await rig.post()).sent
    const sending = await rig.show()
    expect(sending).toContain("SUBMITTING")
    expect(occurrences(sending, text)).toBe(1)
    expect(rig.api.prompt.read().input).toBe("")

    // The stored message arrives before its text part: its row draws nothing yet, so the preview stays.
    await rig.emit({ id: "evt_info", type: "message.updated", properties: { sessionID, info: storedInfo(sent) } })
    expect(rows(rig, sent.messageID)).toHaveLength(1)
    const bare = await rig.show()
    expect(bare).toContain("SUBMITTING")
    expect(occurrences(bare, text)).toBe(1)

    const part = {
      id: "evt_part",
      type: "message.part.updated" as const,
      properties: { sessionID, part: storedText(sent), time: 1 },
    }
    await rig.emit(part)
    const drawn = await rig.show()
    expect(drawn).not.toContain("SUBMITTING")
    expect(occurrences(drawn, text)).toBe(1)

    const updated = storedInfo(sent, storedInfo(sent).time.created + 1)
    await rig.emit({ id: "evt_info_again", type: "message.updated", properties: { sessionID, info: updated } })
    await rig.emit({ ...part, id: "evt_part_again" })
    expect(rows(rig, sent.messageID).map((message) => message.time.created)).toEqual([updated.time.created])
    const moved = await rig.show()
    expect(occurrences(moved, text)).toBe(1)
    expect(moved).not.toContain("SUBMITTING")
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a prompt on its way says when it was sent, as footer.time selects", async () => {
  const datetime_format = { time: "HH:mm:ss" }
  for (const [time, line] of [["user", /SUBMITTING +\d\d:\d\d:\d\d\b/], ["assistant", /SUBMITTING *$/m]] as const)
    await whileRunning({ config: { datetime_format, footer: { time } } }, async (rig) => {
      rig.submit("alpha timed prompt")
      await rig.post()
      expect(await rig.show()).toMatch(line)
    })
})

test("a rejected prompt leaves the transcript and comes back to the composer above newer typing", async () => {
  const text = "gamma rejected prompt"
  await whileRunning({}, async (rig) => {
    rig.submit(text)
    const post = await rig.post()
    const sending = await rig.show()
    expect(sending).toContain("SUBMITTING")
    expect(occurrences(sending, text)).toBe(1)
    const snapshot = rig.api.prompt.snapshot()
    const newer = rig.api.prompt.replace({
      generation: snapshot.generation,
      correlationId: "newer-draft",
      sha256: snapshot.sha256,
      partsSha256: snapshot.partsSha256,
      text: "newer words",
    })
    expect(newer.status).toBe("accepted")
    await post.answer(locked())
    const read = await rig.read()
    expect(read.messageID).toBe(post.sent.messageID)
    await read.answer(notFound())
    const frame = await rig.show()
    expect(frame).toContain("Not sent (database is locked)")
    expect(frame).not.toContain("SUBMITTING")
    expect(rig.api.prompt.read().input).toBe(`${text}\n\n--\n\nnewer words`)
    // Only the composer holds it now.
    expect(occurrences(frame, text)).toBe(1)
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a prompt that may not have been received shows once as UNCONFIRMED", async () => {
  const text = "delta unconfirmed prompt"
  await whileRunning({}, async (rig) => {
    rig.submit(text)
    const post = await rig.post()
    await post.answer(new Response("bad gateway", { status: 502 }))
    const read = await rig.read()
    expect(read.messageID).toBe(post.sent.messageID)
    await read.answer(notFound())
    const frame = await rig.show()
    expect(frame).toContain("UNCONFIRMED")
    expect(footer(frame)).toContain("may not have")
    expect(frame).not.toContain("SUBMITTING")
    expect(occurrences(frame, text)).toBe(1)
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a 408 while the prompt is still being accepted refuses nothing, and the prompt then shows as stored", async () => {
  const text = "delta slow prompt"
  await whileRunning({}, async (rig) => {
    rig.submit(text)
    const post = await rig.post()
    await post.answer(json({ _tag: "Timeout", message: "Request Timeout" }, { status: 408 }))
    await (await rig.read()).answer(notFound())
    const waiting = await rig.show()
    expect(waiting).toContain("UNCONFIRMED")
    expect(waiting).not.toContain("Not sent")
    expect(rig.api.prompt.read().input).toBe("")

    await rig.advance(READBACK_RETRY_MS)
    await (await rig.read()).answer(json(stored(post.sent)))
    const drawn = await rig.show()
    expect(drawn).not.toContain("UNCONFIRMED")
    expect(drawn).not.toContain("Not sent")
    expect(occurrences(drawn, text)).toBe(1)
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a prompt received with none of its events shows as the stored row read back once by ID", async () => {
  const text = "epsilon missed events prompt"
  await whileRunning({}, async (rig) => {
    const { sent, read } = await accepted(rig, text)
    await read.answer(json(stored(sent)))
    const frame = await rig.show()
    expect(occurrences(frame, text)).toBe(1)
    expect(frame).not.toContain("ACCEPTED")
    expect(frame).not.toContain("Submitting prompt")
    expect(partIDs(rig, sent.messageID)).toEqual([storedText(sent).id])
    // A whole retry interval later it is still the one read.
    await rig.advance(READBACK_RETRY_MS)
    expect(rig.lookups).toEqual([sent.messageID])
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a prompt found stored after a gateway error shows as the stored row, not UNCONFIRMED", async () => {
  const text = "zeta gateway prompt"
  await whileRunning({}, async (rig) => {
    rig.submit(text)
    const post = await rig.post()
    await post.answer(new Response("bad gateway", { status: 502 }))
    const read = await rig.read()
    expect(read.messageID).toBe(post.sent.messageID)
    await read.answer(json(stored(post.sent)))
    const frame = await rig.show()
    expect(occurrences(frame, text)).toBe(1)
    expect(frame).not.toContain("SUBMITTING")
    expect(frame).not.toContain("UNCONFIRMED")
    expect(footer(frame) ?? "").not.toContain("may not have")
    expect(rig.lookups).toEqual([post.sent.messageID])
    expect(rig.prompts).toHaveLength(1)
  })
})

test("an accepted prompt whose first readback fails stays ACCEPTED and is read again after the retry interval", async () => {
  const text = "eta retried readback prompt"
  await whileRunning({}, async (rig) => {
    rig.submit(text)
    const post = await rig.post()
    await rig.advance(READBACK_RETRY_MS - 1)
    expect(rig.lookups).toEqual([])

    await post.answer(json({}))
    const first = await rig.read()
    expect(first.messageID).toBe(post.sent.messageID)
    expect(await rig.show()).toContain("ACCEPTED")
    await first.answer(locked())
    const failed = await rig.show()
    expect(failed).toContain("ACCEPTED")
    expect(failed).not.toContain("UNCONFIRMED")
    expect(occurrences(failed, text)).toBe(1)

    await rig.advance(READBACK_RETRY_MS - 1)
    expect(rig.lookups).toEqual([post.sent.messageID])
    await rig.advance(1)
    const retry = await rig.read()
    expect(retry.messageID).toBe(post.sent.messageID)
    await retry.answer(json(stored(post.sent)))
    const recovered = await rig.show()
    expect(recovered).not.toContain("ACCEPTED")
    expect(occurrences(recovered, text)).toBe(1)
    expect(rows(rig, post.sent.messageID)).toHaveLength(1)
    expect(partIDs(rig, post.sent.messageID)).toEqual([storedText(post.sent).id])
    expect(rig.lookups).toEqual([post.sent.messageID, post.sent.messageID])
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a prompt removed while its readback is in flight drops its preview, and the late read cannot restore it", async () => {
  const text = "iota removed prompt"
  await whileRunning({}, async (rig) => {
    const { sent, read } = await accepted(rig, text)
    await rig.emit({ id: "evt_removed", type: "message.removed", properties: { sessionID, messageID: sent.messageID } })
    const removed = await rig.show()
    expect(removed).not.toContain("ACCEPTED")
    expect(occurrences(removed, text)).toBe(0)
    expect(rig.api.prompt.read().input).toBe("")

    await read.answer(json(stored(sent)))
    expect(occurrences(await rig.show(), text)).toBe(0)
    expect(rows(rig, sent.messageID)).toEqual([])
    expect(partIDs(rig, sent.messageID)).toEqual([])
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a prompt whose text part is removed before its row loads drops its preview, and the late read restores nothing", async () => {
  const text = "kappa removed part prompt"
  await whileRunning({}, async (rig) => {
    const { sent, read } = await accepted(rig, text)
    const extra = { ...storedText(sent), id: `${storedText(sent).id}_extra`, text: "kappa extra words" }
    await rig.emit({
      id: "evt_part_removed",
      type: "message.part.removed",
      properties: { sessionID, messageID: sent.messageID, partID: storedText(sent).id },
    })
    const removed = await rig.show()
    expect(removed).not.toContain("ACCEPTED")
    expect(occurrences(removed, text)).toBe(0)

    await read.answer(json({ info: storedInfo(sent), parts: [storedText(sent), extra] }))
    const late = await rig.show()
    expect(occurrences(late, text)).toBe(0)
    expect(occurrences(late, extra.text)).toBe(0)
    expect(rows(rig, sent.messageID)).toEqual([])
    expect(partIDs(rig, sent.messageID)).toEqual([])
    expect(rig.prompts).toHaveLength(1)
  })
})

test("a late read draws the prompt's text but not another part removed while it was in flight", async () => {
  const text = "lambda kept part prompt"
  await whileRunning({}, async (rig) => {
    const { sent, read } = await accepted(rig, text)
    const extra = { ...storedText(sent), id: `${storedText(sent).id}_extra`, text: "lambda extra words" }
    await rig.emit({
      id: "evt_extra_removed",
      type: "message.part.removed",
      properties: { sessionID, messageID: sent.messageID, partID: extra.id },
    })
    expect(await rig.show()).toContain("ACCEPTED")

    await read.answer(json({ info: storedInfo(sent), parts: [storedText(sent), extra] }))
    const late = await rig.show()
    expect(late).not.toContain("ACCEPTED")
    expect(occurrences(late, text)).toBe(1)
    expect(occurrences(late, extra.text)).toBe(0)
    expect(rows(rig, sent.messageID)).toHaveLength(1)
    expect(partIDs(rig, sent.messageID)).toEqual([storedText(sent).id])
  })
})

test("two prompts confirmed out of order keep one exact row each and end in the server's order", async () => {
  const older = "mu older prompt"
  const newer = "nu newer prompt"
  await whileRunning({ height: 40 }, async (rig) => {
    const sentAt = Date.now()
    rig.submit(older)
    const first = await rig.post()
    rig.submit(newer)
    const second = await rig.post()
    expect(typed(first.sent)?.text).toBe(older)
    expect(typed(second.sent)?.text).toBe(newer)
    const sending = await rig.show()
    expect(occurrences(sending, "SUBMITTING")).toBe(2)
    expect(sending.indexOf(older)).toBeLessThan(sending.indexOf(newer))

    // The newer prompt is confirmed first, stored a minute after both were sent.
    await second.answer(json({}))
    const secondRead = await rig.read()
    expect(secondRead.messageID).toBe(second.sent.messageID)
    await secondRead.answer(json(stored(second.sent, sentAt + 60_000)))
    const half = await rig.show()
    expect(occurrences(half, older)).toBe(1)
    expect(occurrences(half, newer)).toBe(1)
    expect(occurrences(half, "SUBMITTING")).toBe(1)
    // Still a preview, the older prompt sorts by when it was sent: before the newer stored row.
    expect(half.indexOf(older)).toBeLessThan(half.indexOf(newer))

    // The server stored the older prompt last, so once confirmed it moves below the newer one.
    await first.answer(json({}))
    const firstRead = await rig.read()
    expect(firstRead.messageID).toBe(first.sent.messageID)
    await firstRead.answer(json(stored(first.sent, sentAt + 120_000)))
    const done = await rig.show()
    expect(done).not.toContain("SUBMITTING")
    expect(done).not.toContain("ACCEPTED")
    expect(occurrences(done, older)).toBe(1)
    expect(occurrences(done, newer)).toBe(1)
    expect(done.indexOf(newer)).toBeLessThan(done.indexOf(older))
    expect(rig.api.state.session.messages(sessionID).map((message) => message.id)).toEqual([
      second.sent.messageID,
      first.sent.messageID,
    ])
    expect(partIDs(rig, first.sent.messageID)).toEqual([storedText(first.sent).id])
    expect(partIDs(rig, second.sent.messageID)).toEqual([storedText(second.sent).id])
    expect(rig.lookups).toEqual([second.sent.messageID, first.sent.messageID])
    expect(rig.prompts).toHaveLength(2)
  })
})

test("an accepted prompt whose events were lost while the SDK's event stream reattached is read back by ID, not sent again", async () => {
  const text = "omicron reattached stream prompt"
  await whileRunning({ sse: true }, async (rig) => {
    // The SDK's own `/global/event` subscription carries events over HTTP.
    expect(rig.streams).toHaveLength(1)
    await rig.emit(busy("evt_busy"))
    rig.submit(text)
    const post = await rig.post()
    // The server ends the stream while the prompt is in flight, so its stored events never reach the app.
    await rig.disconnect()
    await post.answer(json({}))
    const first = await rig.read()
    expect(first.messageID).toBe(post.sent.messageID)
    await first.answer(locked())
    expect(await rig.show()).toContain("ACCEPTED")

    await rig.advance(SSE_RETRY_MS - 1)
    expect(rig.streams).toHaveLength(1)
    await rig.advance(1)
    await rig.attached()
    expect(rig.streams).toHaveLength(2)
    // The new stream is live but replays nothing, so the prompt is still only the accepted preview.
    await rig.emit(busy("evt_busy_again"))
    const reattached = await rig.show()
    expect(reattached).toContain("ACCEPTED")
    expect(occurrences(reattached, text)).toBe(1)
    expect(rows(rig, post.sent.messageID)).toEqual([])
    expect(rig.lookups).toEqual([post.sent.messageID])

    await rig.advance(READBACK_RETRY_MS - SSE_RETRY_MS - 1)
    expect(rig.lookups).toEqual([post.sent.messageID])
    await rig.advance(1)
    const retry = await rig.read()
    expect(retry.messageID).toBe(post.sent.messageID)
    await retry.answer(json(stored(post.sent)))
    const recovered = await rig.show()
    expect(recovered).not.toContain("ACCEPTED")
    expect(occurrences(recovered, text)).toBe(1)
    expect(rows(rig, post.sent.messageID)).toHaveLength(1)
    expect(partIDs(rig, post.sent.messageID)).toEqual([storedText(post.sent).id])
    expect(rig.lookups).toEqual([post.sent.messageID, post.sent.messageID])
    expect(rig.prompts).toHaveLength(1)
    expect(rig.streams).toHaveLength(2)
  })
})

test("a session deleted between readbacks retires its accepted prompt: it is neither read again nor sent again", async () => {
  const text = "sigma deleted session prompt"
  await whileRunning({}, async (rig) => {
    const { sent, read } = await accepted(rig, text)
    await read.answer(locked())
    expect(await rig.show()).toContain("ACCEPTED")
    await rig.emit({ id: "evt_deleted", type: "session.deleted", properties: { sessionID, info: session } })
    expect(await rig.show()).not.toContain("ACCEPTED")
    await rig.advance(READBACK_RETRY_MS * READBACK_LIMIT)
    expect(occurrences(await rig.show(), text)).toBe(0)
    expect(rig.lookups).toEqual([sent.messageID])
    expect(rig.prompts).toHaveLength(1)
  })
})

test(`an accepted prompt whose ${READBACK_LIMIT} readbacks all fail stops reading and shows ${exhausted}`, async () => {
  const text = "tau exhausted readback prompt"
  await whileRunning({}, async (rig) => {
    const { sent, read } = await accepted(rig, text)
    await read.answer(locked())
    const retry = async (left: number): Promise<void> => {
      if (left === 0) return
      const waiting = await rig.show()
      expect(waiting).toContain("ACCEPTED")
      expect(waiting).not.toContain(exhausted)
      await rig.advance(READBACK_RETRY_MS)
      const next = await rig.read()
      expect(next.messageID).toBe(sent.messageID)
      await next.answer(locked())
      return retry(left - 1)
    }
    await retry(READBACK_LIMIT - 1)
    expect(rig.lookups).toEqual(Array.from({ length: READBACK_LIMIT }, () => sent.messageID))
    const frame = await rig.show()
    expect(frame).toContain(exhausted)
    expect(occurrences(frame, text)).toBe(1)

    await rig.advance(READBACK_RETRY_MS * 3)
    const later = await rig.show()
    expect(later).toContain(exhausted)
    expect(occurrences(later, text)).toBe(1)
    expect(rig.lookups).toHaveLength(READBACK_LIMIT)
    expect(rig.prompts).toHaveLength(1)
  })
})

const at = (index: number) => session.time.created + index * 1_000
const earlier = (index: number) =>
  stored(
    {
      messageID: `msg_earlier_${index}`,
      parts: [{ id: `prt_earlier_${index}`, type: "text", text: `earlier prompt ${index}` }],
    },
    at(index),
  )
const cropped = { home: true, hydrate: true, height: 40, config: { transcript: { max_messages: 2 } } }

// On the home screen, sends `text` and opens its session cropped to two recent rows: earlier prompt 0 stays pinned
// above seven hidden messages, then come earlier prompts 8 and 9. The POST is accepted and the first readback held.
async function acceptedBesideGap(rig: Rig, text: string) {
  rig.submit(text)
  const [post, recent] = await Promise.all([rig.post(), rig.history()])
  expect(recent.url.searchParams.get("limit")).toBe("2")
  await recent.answer(json([earlier(8), earlier(9)], { headers: { "x-total-count": "10" } }))
  const first = await rig.history()
  expect(first.url.searchParams.get("order")).toBe("asc")
  await first.answer(json([earlier(0)], { headers: { "x-total-count": "10" } }))
  await rig.show()
  expect(messageIDs(rig)).toEqual([earlier(0).info.id, earlier(8).info.id, earlier(9).info.id])
  await post.answer(json({}))
  const read = await rig.read()
  expect(read.messageID).toBe(post.sent.messageID)
  const frame = await rig.show()
  expect(frame).toContain("ACCEPTED")
  expect(occurrences(frame, text)).toBe(1)
  return { sent: post.sent, read }
}

test("an accepted prompt read back into the known hidden gap drops its preview and draws no row or part", async () => {
  const text = "pi paged out prompt"
  await whileRunning(cropped, async (rig) => {
    const { sent, read } = await acceptedBesideGap(rig, text)
    // Stored after the pinned prompt and before the oldest recent row, so it is proven to sit in the hidden gap.
    await read.answer(json(stored(sent, at(4))))
    const frame = await rig.show()
    expect(frame).not.toContain("ACCEPTED")
    expect(frame).not.toContain("SUBMITTING")
    expect(occurrences(frame, text)).toBe(0)
    expect(messageIDs(rig)).toEqual([earlier(0).info.id, earlier(8).info.id, earlier(9).info.id])
    expect(partIDs(rig, sent.messageID)).toEqual([])
    await rig.advance(READBACK_RETRY_MS)
    expect(rig.lookups).toEqual([sent.messageID])
    expect(rig.prompts).toHaveLength(1)
  })
})

test("an accepted prompt read back where no recent row bounds the hidden gap stays ACCEPTED and is read again", async () => {
  const text = "rho unbounded gap prompt"
  await whileRunning(cropped, async (rig) => {
    const { sent, read } = await acceptedBesideGap(rig, text)
    // With both recent rows gone, a row at the gap's edge may be new rather than hidden.
    await rig.emit({
      id: "evt_removed_8",
      type: "message.removed",
      properties: { sessionID, messageID: earlier(8).info.id },
    })
    await rig.emit({
      id: "evt_removed_9",
      type: "message.removed",
      properties: { sessionID, messageID: earlier(9).info.id },
    })
    expect(messageIDs(rig)).toEqual([earlier(0).info.id])
    await read.answer(json(stored(sent, at(4))))
    const frame = await rig.show()
    expect(frame).toContain("ACCEPTED")
    expect(occurrences(frame, text)).toBe(1)
    expect(messageIDs(rig)).toEqual([earlier(0).info.id])
    expect(partIDs(rig, sent.messageID)).toEqual([])

    await rig.advance(READBACK_RETRY_MS)
    const again = await rig.read()
    expect(again.messageID).toBe(sent.messageID)
    await again.answer(json(stored(sent, at(4))))
    expect(await rig.show()).toContain("ACCEPTED")
    expect(rig.lookups).toEqual([sent.messageID, sent.messageID])
    expect(rig.prompts).toHaveLength(1)
  })
})
