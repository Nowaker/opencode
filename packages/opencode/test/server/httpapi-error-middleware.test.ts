import { NodeServices } from "@effect/platform-node"
import { NamedError } from "@opencode-ai/core/util/error"
import { describe, expect } from "bun:test"
import { ConfigErrorV1 } from "@opencode-ai/core/v1/config/error"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { Effect, Layer, Logger, Predicate, Schema } from "effect"
import { LockTimeoutError, SqlError } from "effect/unstable/sql/SqlError"
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/unstable/http"
import { errorLayer } from "../../src/server/routes/instance/httpapi/middleware/error"
import { NotFoundError } from "../../src/storage/storage"
import { testEffect } from "../lib/effect"
import { testHttpServer } from "../lib/http-server"

const it = testEffect(Layer.mergeAll(testHttpServer, NodeServices.layer))

function expectUnknownErrorBody(body: unknown) {
  expect(body).toMatchObject({
    name: "UnknownError",
    data: { message: "Unexpected server error. Check server logs for details." },
  })
  expect((body as { data?: { ref?: unknown } }).data?.ref).toMatch(/^err_[0-9a-f-]{8}$/)
}

describe("HttpApi error middleware", () => {
  it.live("offers manual retry guidance for SQLite BUSY and logs one sanitized transaction diagnostic", () => {
    const messages: unknown[] = []
    const privateText = "private SQL, parameter, prompt and native message"
    return Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const error = new SqlError({
        reason: new LockTimeoutError({
          operation: "execute",
          message: privateText,
          cause: Object.assign(new Error(privateText), { code: "SQLITE_BUSY", errno: 5 }),
        }),
      })
      yield* HttpRouter.add(
        "GET",
        "/sql-failure",
        DatabaseTransaction.immediate(db, () => Effect.fail(error)).pipe(Effect.orDie),
      ).pipe(Layer.provide(errorLayer), HttpRouter.serve, Layer.build)

      const response = yield* HttpClientRequest.get("/sql-failure").pipe(HttpClient.execute)
      const body = yield* response.json
      expect(response.status).toBe(500)
      const decoded = Schema.decodeUnknownSync(NamedError.Unknown.Schema)(body)
      expect(body).toEqual(decoded)
      expect(decoded.data.ref).toMatch(/^err_[0-9a-f-]{8}$/)
      expect(decoded.data.message).toMatch(/\bSQLITE_BUSY\b/)
      expect(decoded.data.message).toMatch(/\b(?:retry|try again|resend|resubmit)\b/i)
      expect(JSON.stringify(body)).not.toContain(privateText)
      const logged = messages.filter((entry) => Array.isArray(entry) && entry[0] === "failed")
      expect(logged).toHaveLength(1)
      const entry = logged[0]
      if (
        !Array.isArray(entry) ||
        !Predicate.hasProperty(entry[1], "ref") ||
        !Predicate.hasProperty(entry[1], "sqlite")
      ) {
        throw new Error("missing structured failure log")
      }
      expect(entry[1].ref).toBe(decoded.data.ref)
      expect(entry[1].sqlite).toMatchObject({
        phase: "body",
        nested: false,
        attempts: 1,
        pid: process.pid,
        reason: "LockTimeoutError",
        operation: "execute",
        nativeCode: "SQLITE_BUSY",
      })
      expect(JSON.stringify(entry[1].sqlite)).not.toContain(privateText)
    }).pipe(
      Effect.provide(Database.layerFromPath(":memory:")),
      Effect.provide(Logger.layer([Logger.make<unknown, void>((options) => messages.push(options.message))])),
    )
  })

  it.live("returns a safe body for unknown 500 defects", () =>
    Effect.gen(function* () {
      yield* HttpRouter.add("GET", "/boom", Effect.die(new Error("secret stack marker"))).pipe(
        Layer.provide(errorLayer),
        HttpRouter.serve,
        Layer.build,
      )

      const response = yield* HttpClientRequest.get("/boom").pipe(HttpClient.execute)
      const body = yield* response.json

      expect(response.status).toBe(500)
      expectUnknownErrorBody(body)
      expect(JSON.stringify(body)).not.toContain("secret stack marker")
    }),
  )

  it.live("returns a safe body for named defects", () =>
    Effect.gen(function* () {
      yield* HttpRouter.add(
        "GET",
        "/named",
        Effect.die(new NamedError.Unknown({ message: "secret named marker" })),
      ).pipe(Layer.provide(errorLayer), HttpRouter.serve, Layer.build)

      const response = yield* HttpClientRequest.get("/named").pipe(HttpClient.execute)
      const body = yield* response.json

      expect(response.status).toBe(500)
      expectUnknownErrorBody(body)
      expect(JSON.stringify(body)).not.toContain("secret named marker")
    }),
  )

  it.live("returns invalid config defects as structured client errors", () =>
    Effect.gen(function* () {
      const configError = new ConfigErrorV1.InvalidError({
        path: "/tmp/opencode.json",
        issues: [{ message: "Expected object", path: ["provider", "anthropic", "options"] }],
      })

      yield* HttpRouter.add("GET", "/config-error", Effect.die(configError)).pipe(
        Layer.provide(errorLayer),
        HttpRouter.serve,
        Layer.build,
      )

      const response = yield* HttpClientRequest.get("/config-error").pipe(HttpClient.execute)
      const body = yield* response.json
      const serialized = JSON.stringify(body)

      expect(response.status).toBe(400)
      expect(body).toMatchObject({
        name: "ConfigInvalidError",
        data: {
          path: "/tmp/opencode.json",
          issues: [{ message: "Expected object", path: ["provider", "anthropic", "options"] }],
        },
      })
      expect(serialized).toContain("/tmp/opencode.json")
      expect(serialized).toContain("anthropic")
    }),
  )

  it.live("returns remote auth defects as structured client errors", () =>
    Effect.gen(function* () {
      const configError = new ConfigErrorV1.RemoteAuthError({
        url: "https://example.com",
        remote: "https://config.example.com/opencode.json",
      })

      yield* HttpRouter.add("GET", "/remote-auth-error", Effect.die(configError)).pipe(
        Layer.provide(errorLayer),
        HttpRouter.serve,
        Layer.build,
      )

      const response = yield* HttpClientRequest.get("/remote-auth-error").pipe(HttpClient.execute)
      const body = yield* response.json

      expect(response.status).toBe(400)
      expect(body).toEqual(configError.toObject())
    }),
  )

  it.live("does not map storage not-found defects to 404", () =>
    Effect.gen(function* () {
      yield* HttpRouter.add(
        "GET",
        "/missing",
        Effect.die(new NotFoundError({ message: "Resource not found: secret" })),
      ).pipe(Layer.provide(errorLayer), HttpRouter.serve, Layer.build)

      const response = yield* HttpClientRequest.get("/missing").pipe(HttpClient.execute)
      const body = yield* response.json

      expect(response.status).toBe(500)
      expectUnknownErrorBody(body)
    }),
  )
})
