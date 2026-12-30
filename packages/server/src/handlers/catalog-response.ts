import { Catalog } from "@opencode-ai/core/catalog"
import { Location } from "@opencode-ai/core/location"
import { Effect, Result, Schema } from "effect"
import { HttpServerResponse } from "effect/unstable/http"

export function catalogResponse<A>(
  schema: Schema.Codec<{ readonly location: Location.Info; readonly data: A }, unknown, unknown, never>,
  select: (snapshot: Catalog.Snapshot) => A,
) {
  const encode = Schema.encodeResult(Schema.fromJsonString(Schema.toCodecJson(schema)))
  const bodies = new WeakMap<Location.Interface, WeakMap<Catalog.Snapshot, HttpServerResponse.HttpServerResponse>>()

  return Effect.fnUntraced(function* () {
    const location = yield* Location.Service
    const catalog = yield* Catalog.Service
    const snapshot = yield* catalog.snapshot()
    const previous = bodies.get(location)?.get(snapshot)
    if (previous) return previous

    // No yield between encoding and publication: a cancelled request cannot strand other readers.
    const payload = {
      location: new Location.Info({
        directory: location.directory,
        workspaceID: location.workspaceID,
        project: location.project,
      }),
      data: select(snapshot),
    }
    const encoded = encode(payload)
    // Defer invalid data to HttpApi's normal schema-error middleware, without caching it.
    if (Result.isFailure(encoded)) return payload
    const response = HttpServerResponse.text(encoded.success, { contentType: "application/json" })
    const cache = bodies.get(location) ?? new WeakMap()
    cache.set(snapshot, response)
    bodies.set(location, cache)
    return response
  })
}
