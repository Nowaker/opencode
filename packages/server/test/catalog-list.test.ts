import { expect, test } from "bun:test"
import { Catalog } from "@opencode-ai/core/catalog"
import { Location } from "@opencode-ai/core/location"
import { ModelV2 } from "@opencode-ai/core/model"
import { Project } from "@opencode-ai/core/project"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { WorkspaceV2 } from "@opencode-ai/core/workspace"
import { ModelGroup } from "@opencode-ai/protocol/groups/model"
import { ProviderGroup } from "@opencode-ai/protocol/groups/provider"
import { Authorization } from "@opencode-ai/protocol/middleware/authorization"
import { Effect, Layer, Option } from "effect"
import { HttpRouter, HttpServer, HttpServerRequest } from "effect/unstable/http"
import { HttpApi, HttpApiBuilder, HttpApiMiddleware } from "effect/unstable/httpapi"
import { ServerAuth } from "../src/auth"
import { modelList } from "../src/handlers/model"
import { providerList } from "../src/handlers/provider"
import { response } from "../src/location"
import { authorizationLayer } from "../src/middleware/authorization"
import { SchemaErrorMiddleware, schemaErrorLayer } from "../src/middleware/schema-error"

class CatalogLocation extends HttpApiMiddleware.Service<CatalogLocation, { provides: Catalog.Service | Location.Service }>()(
  "CatalogListTest.Location",
) {}

const providerID = ProviderV2.ID.make("fixture")
const provider = ProviderV2.Info.make({ ...ProviderV2.Info.empty(providerID), name: "Café" })
const modelID = ModelV2.ID.make("test-model")
const model = ModelV2.Info.make({ ...ModelV2.Info.empty(providerID, modelID), name: "é 🚀", family: undefined })

function fixtureLocation(path: string) {
  const directory = AbsolutePath.make(path)
  return new Location.Info({
    directory,
    workspaceID: path === "/démo" ? WorkspaceV2.ID.make("wrk_catalog_fixture") : undefined,
    project: { id: Project.ID.global, directory },
  })
}

test("catalog list hits match the default HttpApi wire bytes at each location", async () => {
  const left = fixtureLocation("/démo")
  const right = fixtureLocation("/elsewhere")
  let snapshot: Catalog.Snapshot = { providers: [provider], models: [model] }
  const catalog = Catalog.Service.of({
    transform: () => Effect.die("unused Catalog.transform"),
    reload: () => Effect.void,
    snapshot: () => Effect.sync(() => snapshot),
    provider: {
      all: () => Effect.succeed([provider]),
      available: () => Effect.sync(() => [...snapshot.providers]),
      get: () => Effect.succeed(provider),
    },
    model: {
      all: () => Effect.succeed([model]),
      available: () => Effect.sync(() => [...snapshot.models]),
      get: () => Effect.succeed(model),
      default: () => Effect.succeed(model),
      small: () => Effect.succeed(undefined),
    },
  })
  const api = HttpApi.make("server")
    .add(ModelGroup.middleware(CatalogLocation), ProviderGroup.middleware(CatalogLocation))
    .middleware(Authorization)
    .middleware(SchemaErrorMiddleware)
  const routes = (cached: boolean) =>
    Layer.merge(
      HttpApiBuilder.group(api, "server.model", (handlers) =>
        handlers.handle("model.list", cached ? modelList : () => response(catalog.model.available())),
      ),
      HttpApiBuilder.group(api, "server.provider", (handlers) =>
        handlers
          .handle("provider.list", cached ? providerList : () => response(catalog.provider.available()))
          .handle("provider.get", () => response(Effect.succeed(provider))),
      ),
    )
  const dependencies = Layer.mergeAll(
    Layer.succeed(
      CatalogLocation,
      CatalogLocation.of((effect) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const location = request.headers["x-fixture-location"] === "right" ? right : left
          return yield* effect.pipe(
            Effect.provideService(Location.Service, location),
            Effect.provideService(Catalog.Service, catalog),
          )
        }),
      ),
    ),
    authorizationLayer.pipe(
      Layer.provide(ServerAuth.Config.configLayer({ username: "fixture", password: Option.none() })),
    ),
    schemaErrorLayer,
    HttpServer.layerServices,
  )
  const web = (cached: boolean) =>
    HttpRouter.toWebHandler(HttpApiBuilder.layer(api).pipe(Layer.provide(routes(cached)), Layer.provide(dependencies)))
  const baseline = web(false)
  const candidate = web(true)
  const verify = async (locations: readonly string[]) => {
    for (const path of ["/api/model", "/api/provider"]) {
      for (const location of locations) {
        const request = () => new Request(`http://catalog.test${path}`, { headers: { "x-fixture-location": location } })
        const [before, after] = await Promise.all([baseline.handler(request()), candidate.handler(request())])
        expect(before.status).toBe(200)
        expect(after.status).toBe(before.status)
        expect(after.headers.get("content-type")).toBe(before.headers.get("content-type"))
        expect(new Uint8Array(await after.arrayBuffer())).toEqual(new Uint8Array(await before.arrayBuffer()))
      }
    }
  }
  try {
    await verify(["left", "right", "left"])
    snapshot = {
      providers: [ProviderV2.Info.make({ ...provider, name: "Refreshed provider" })],
      models: [ModelV2.Info.make({ ...model, name: "Refreshed model" })],
    }
    await verify(["left", "left"])
  } finally {
    await Promise.all([baseline.dispose(), candidate.dispose()])
  }
})
