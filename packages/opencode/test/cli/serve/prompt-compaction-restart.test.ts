import { expect } from "bun:test"
import { Database } from "bun:sqlite"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { Effect } from "effect"
import path from "node:path"
import { MessageID, PartID } from "../../../src/session/schema"
import { cliIt } from "../../lib/cli-process"
import { pollWithTimeout } from "../../lib/effect"
import { testProviderConfig } from "../../lib/test-provider"

for (const outcome of ["succeeds", "fails", "finished before settlement"] as const) {
  cliIt.live(`answers persisted unread input once after restart when manual compaction ${outcome}`, ({ home, llm, opencode }) =>
    Effect.gen(function* () {
      const dbPath = path.join(home, "unread-prompt.db")
      const launch = {
        hostname: "127.0.0.1",
        env: {
          OPENCODE_DB: dbPath,
          OPENCODE_CONFIG_CONTENT: JSON.stringify({
            ...testProviderConfig(llm.url),
            model: "test/test-model",
            enabled_providers: ["test"],
            compaction: { preserve_recent_tokens: 0 },
          }),
        },
      }
      const human = "fixture unread human prompt"
      const answer = "fixture answer to unread work"
      const draft = "fixture rolled-back summary narrative"
      const finished = outcome === "finished before settlement"
      const requests = outcome === "succeeds" ? 3 : 4
      const request = () => ({ signal: AbortSignal.timeout(20_000) })
      yield* llm.text("fixture earlier answer")
      if (outcome === "fails") for (let i = 0; i < 2; i++) yield* llm.error(400, { error: { message: "fixture summary failure" } })
      if (outcome === "succeeds") yield* llm.text("fixture summary")
      if (finished) {
        yield* llm.textMatch((hit) => JSON.stringify(hit.body.messages).includes(human), answer)
        yield* llm.text(draft)
        yield* llm.text("fixture retried summary")
      } else yield* llm.text(answer)

      const earlier = yield* Effect.scoped(Effect.gen(function* () {
        const server = yield* opencode.serve(launch)
        const api = createOpencodeClient({ baseUrl: server.url, directory: home })
        const earlier = yield* Effect.promise(async () => {
          const created = await api.session.create({ title: "Unread prompt restart" }, { ...request(), throwOnError: true })
          return (await api.session.prompt({
            sessionID: created.data.id,
            parts: [{ type: "text", text: "fixture earlier prompt" }],
          }, { ...request(), throwOnError: true })).data.info
        })
        expect(earlier.finish).toBe("stop")
        expect(yield* llm.hits).toHaveLength(1)
        return earlier
      }))
      const sessionID = earlier.sessionID

      {
        // Persist the state immediately before the loop sees the marker. The summarize endpoint creates the
        // marker and runs the loop in one call; seed SQLite after the first server has stopped.
        using db = new Database(dbPath)
        const time = Math.max(Date.now(), (earlier.time.completed ?? earlier.time.created) + 1)
        db.transaction(() => {
          const rows = [
            { type: "text", text: human },
            { type: "compaction", auto: false },
            ...(!finished ? [{ type: "text", synthetic: true, text: "fixture directive\n<!-- OMO_INTERNAL_INITIATOR -->" }] : []),
          ]
          rows.forEach((part, index) => {
            const at = time + index
            const id = MessageID.ascending()
            const row = db.run(
              "INSERT INTO message (id, session_id, time_created, time_updated, data) SELECT ?, session_id, ?, ?, json_patch(data, ?) FROM message WHERE id = ?",
              [id, at, at, JSON.stringify({ time: { created: at }, noReply: index === 0 ? false : null }), earlier.parentID],
            )
            expect(row.changes).toBe(1)
            db.run("INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)",
              [PartID.ascending(), id, earlier.sessionID, at, at, JSON.stringify(part)])
          })
        })()
        // Roll back the settlement transaction after the provider finishes, without a race against the next write.
        if (finished) db.run("CREATE TRIGGER interrupt_settlement BEFORE DELETE ON message BEGIN SELECT RAISE(ABORT, 'fixture settlement interrupted'); END")
      }

      const drain = (receipt: number) => Effect.scoped(Effect.gen(function* () {
        const server = yield* opencode.serve(launch)
        const api = createOpencodeClient({ baseUrl: server.url, directory: home })
        const sent = yield* Effect.promise(() => api.session.sendNow({ sessionID }, request()))
        expect(sent.response.status).toBe(200)
        yield* llm.wait(receipt)
        yield* pollWithTimeout(Effect.promise(async () => {
          const status = await api.session.status({}, { ...request(), throwOnError: true })
          return status.data[sessionID] ? undefined : true
        }), "the restarted turn never became idle")
      }))
      if (finished) {
        yield* drain(2)
        expect(yield* llm.hits).toHaveLength(2)
        using db = new Database(dbPath)
        expect(db.query<{ finish: string | null }, [string]>(
          "SELECT json_extract(data, '$.finish') AS finish FROM message WHERE session_id = ? AND json_extract(data, '$.summary') = 1",
        ).all(sessionID)).toEqual([{ finish: null }])
        db.run("DROP TRIGGER interrupt_settlement")
      }
      yield* drain(requests)

      const restarted = yield* opencode.serve(launch)
      const api = createOpencodeClient({ baseUrl: restarted.url, directory: home })
      const reopened = yield* Effect.promise(() => api.session.messages({ sessionID }, { ...request(), throwOnError: true }))
      expect(reopened.data.flatMap(({ parts }) => parts).filter((part) => part.type === "text" && part.text === answer)).toHaveLength(1)
      const drained = yield* Effect.promise(() => api.session.sendNow({ sessionID }, request()))
      expect(drained.error).toMatchObject({ reason: "empty" })
      const hits = yield* llm.hits
      expect(hits).toHaveLength(requests)
      for (const summary of hits.slice(1, -1)) {
        expect(JSON.stringify(summary.body.messages)).toContain("fixture earlier prompt")
        expect(JSON.stringify(summary.body.messages)).not.toContain(human)
        expect(JSON.stringify(summary.body.messages)).not.toContain(draft)
      }
      expect(JSON.stringify(hits.at(-1)?.body.messages).split(human)).toHaveLength(2)
    }),
    60_000,
  )
}
