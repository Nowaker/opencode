import { NodeHttpServer } from "@effect/platform-node"
import { Layer } from "effect"
import { FetchHttpClient, HttpServer } from "effect/unstable/http"
import * as Http from "node:http"

/**
 * `NodeHttpServer.layerTest` on 127.0.0.1. On every address, macOS can hand out a port another program holds on
 * 127.0.0.1, which then gets the requests: a running opencode answered them with 401 or 404.
 */
export const testHttpServer = HttpServer.layerTestClient.pipe(
  Layer.provide(
    Layer.fresh(FetchHttpClient.layer).pipe(
      Layer.provide(Layer.succeed(FetchHttpClient.RequestInit)({ keepalive: false })),
    ),
  ),
  Layer.provideMerge(NodeHttpServer.layer(Http.createServer, { host: "127.0.0.1", port: 0 })),
)
