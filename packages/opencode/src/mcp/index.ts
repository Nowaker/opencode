import path from "node:path"
import { pathToFileURL } from "node:url"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import { Client, type ClientOptions } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import {
  ListRootsRequestSchema,
  type LoggingMessageNotification,
  LoggingMessageNotificationSchema,
  type Tool as MCPToolDef,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { Config } from "@/config/config"
import { ConfigMCPV1 } from "@opencode-ai/core/v1/config/mcp"
import { NamedError } from "@opencode-ai/core/util/error"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { withTimeout } from "@/util/timeout"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { McpOAuthPendingProvider, McpOAuthProvider, OAUTH_CALLBACK_PATH } from "./oauth-provider"
import { McpOAuthCallback } from "./oauth-callback"
import { McpAuth } from "./auth"
import { EventV2Bridge } from "@/event-v2-bridge"
import { TuiEvent } from "@/server/tui-event"
import { Cause, Effect, Exit, Layer, Context, Schema, Stream } from "effect"
import { EffectBridge } from "@/effect/bridge"
import { InstanceState } from "@/effect/instance-state"
import { InstanceActivity } from "@/project/instance-activity"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { McpCatalog } from "./catalog"
import { McpPendingAuth } from "./pending-auth"
import { McpEvent } from "@opencode-ai/schema/mcp-event"
import { McpBrowser } from "./browser"
import { AuthFlowError, AuthStartOptions, externalAuth, type AuthCompletion } from "./external-auth"

const DEFAULT_TIMEOUT = 30_000
const CLIENT_OPTIONS = {
  capabilities: {
    // https://github.com/anomalyco/opencode/issues/11948
    // sampling: {},
    // https://github.com/anomalyco/opencode/issues/23066
    // elicitation: {},
    // https://github.com/anomalyco/opencode/issues/2308
    roots: {},
    // https://github.com/anomalyco/opencode/issues/28567
    // tasks: {},
  },
} satisfies ClientOptions

export const Resource = Schema.Struct({
  name: Schema.String,
  uri: Schema.String,
  description: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  client: Schema.String,
}).annotate({ identifier: "McpResource" })
export type Resource = Schema.Schema.Type<typeof Resource>

export const ToolsChanged = McpEvent.ToolsChanged

export const BrowserOpenFailed = McpEvent.BrowserOpenFailed

export const Failed = NamedError.create("MCPFailed", {
  name: Schema.String,
})

export class NotFoundError extends Schema.TaggedErrorClass<NotFoundError>()("MCP.NotFoundError", {
  name: Schema.String,
}) {}

type MCPClient = Client

function createClient(directory: string) {
  const client = new Client({ name: "opencode", version: InstallationVersion }, CLIENT_OPTIONS)
  client.setRequestHandler(ListRootsRequestSchema, () =>
    Promise.resolve({ roots: [{ uri: pathToFileURL(directory).href }] }),
  )
  return client
}

const StatusConnected = Schema.Struct({ status: Schema.Literal("connected") }).annotate({
  identifier: "MCPStatusConnected",
})
const StatusDisabled = Schema.Struct({ status: Schema.Literal("disabled") }).annotate({
  identifier: "MCPStatusDisabled",
})
const StatusFailed = Schema.Struct({ status: Schema.Literal("failed"), error: Schema.String }).annotate({
  identifier: "MCPStatusFailed",
})
const StatusNeedsAuth = Schema.Struct({ status: Schema.Literal("needs_auth") }).annotate({
  identifier: "MCPStatusNeedsAuth",
})
const StatusNeedsClientRegistration = Schema.Struct({
  status: Schema.Literal("needs_client_registration"),
  error: Schema.String,
}).annotate({ identifier: "MCPStatusNeedsClientRegistration" })

export const Status = Schema.Union([
  StatusConnected,
  StatusDisabled,
  StatusFailed,
  StatusNeedsAuth,
  StatusNeedsClientRegistration,
]).annotate({ identifier: "MCPStatus", discriminator: "status" })
export type Status = Schema.Schema.Type<typeof Status>

/** One server's tools as this process holds them. `tools` exists only while connected, so an empty list means none. */
export const ToolList = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("connected"),
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optional(Schema.String),
        inputSchema: Schema.Record(Schema.String, Schema.Unknown),
      }).annotate({ identifier: "MCPToolInfo" }),
    ),
  }).annotate({ identifier: "MCPToolListConnected" }),
  Schema.Struct({
    status: Schema.Literals(["disabled", "failed", "needs_auth", "needs_client_registration"]),
  }).annotate({ identifier: "MCPToolListNotConnected" }),
]).annotate({ identifier: "MCPToolList" })
export type ToolList = Schema.Schema.Type<typeof ToolList>

// Store transports for OAuth servers to allow finishing auth
type TransportWithAuth = StreamableHTTPClientTransport | SSEClientTransport
const pendingOAuthTransports = new Map<
  string,
  { directory: string; transport: TransportWithAuth; provider?: McpOAuthPendingProvider }
>()
const startingOAuth = new Set<string>()

// Prompt cache types
type PromptInfo = Awaited<ReturnType<MCPClient["listPrompts"]>>["prompts"][number]
type ResourceInfo = Awaited<ReturnType<MCPClient["listResources"]>>["resources"][number]
type ResourceTemplateInfo = Awaited<ReturnType<MCPClient["listResourceTemplates"]>>["resourceTemplates"][number]
type McpEntry = NonNullable<ConfigV1.Info["mcp"]>[string]

function isMcpConfigured(entry: McpEntry): entry is ConfigMCPV1.Info {
  return typeof entry === "object" && entry !== null && "type" in entry
}

function remoteURL(value: string) {
  if (URL.canParse(value)) return new URL(value)
}

// The configured desktop redirect: explicit redirectUri, else the callbackPort shorthand, else the default.
function configuredRedirectUri(mcp: ConfigMCPV1.Info) {
  if (mcp.type !== "remote" || typeof mcp.oauth !== "object") return undefined
  const { redirectUri, callbackPort } = mcp.oauth
  return redirectUri ?? (callbackPort ? `http://127.0.0.1:${callbackPort}${OAUTH_CALLBACK_PATH}` : undefined)
}

interface CreateResult {
  mcpClient?: MCPClient
  status: Status
  defs?: MCPToolDef[]
  instructions?: string
}

interface AuthResult {
  authorizationUrl: string
  oauthState: string
  client?: MCPClient
  callbackMode?: "external"
  expiresAt?: number
  status?: "connected"
}

// --- Effect Service ---

interface State {
  config: Record<string, ConfigMCPV1.Info>
  status: Record<string, Status>
  clients: Record<string, MCPClient>
  defs: Record<string, MCPToolDef[]>
  instructions: Record<string, string>
}

export interface ServerInstructions {
  name: string
  instructions: string
  tools: string[]
}

/** An MCP tool in its native shape; consumers adapt it to their own tool format. */
export interface McpTool {
  /** Shared cached definition; consumers must copy rather than mutate it. */
  readonly def: MCPToolDef
  readonly client: MCPClient
  readonly timeout?: number
  /** The configured server name, as written in the `mcp` config. */
  readonly server: string
  /** The server's `tool_timeout`: default time limit in ms for a call to its tools, `false` for none. */
  readonly toolTimeout?: number | false
}

export interface Interface {
  readonly status: () => Effect.Effect<Record<string, Status>>
  readonly clients: () => Effect.Effect<Record<string, MCPClient>>
  readonly instructions: () => Effect.Effect<ServerInstructions[]>
  readonly tools: () => Effect.Effect<Record<string, McpTool>>
  readonly toolList: (name: string) => Effect.Effect<ToolList, NotFoundError>
  readonly prompts: () => Effect.Effect<Record<string, PromptInfo & { client: string }>>
  readonly resources: (clientName?: string) => Effect.Effect<Record<string, ResourceInfo & { client: string }>>
  readonly resourceTemplates: (
    clientName?: string,
  ) => Effect.Effect<Record<string, ResourceTemplateInfo & { client: string }>>
  readonly add: (name: string, mcp: ConfigMCPV1.Info) => Effect.Effect<{ status: Record<string, Status> | Status }>
  readonly connect: (name: string) => Effect.Effect<void, NotFoundError>
  readonly disconnect: (name: string) => Effect.Effect<void, NotFoundError>
  readonly getPrompt: (
    clientName: string,
    name: string,
    args?: Record<string, string>,
  ) => Effect.Effect<Awaited<ReturnType<MCPClient["getPrompt"]>> | undefined>
  readonly readResource: (
    clientName: string,
    resourceUri: string,
  ) => Effect.Effect<Awaited<ReturnType<MCPClient["readResource"]>> | undefined>
  readonly startAuth: (
    mcpName: string,
    options?: AuthStartOptions,
  ) => Effect.Effect<AuthResult, NotFoundError | AuthFlowError>
  readonly authenticate: (
    mcpName: string,
    onAuthorization?: (authorizationUrl: string) => void,
  ) => Effect.Effect<Status, NotFoundError | AuthFlowError>
  readonly finishAuth: (
    mcpName: string,
    authorizationCode: string | undefined,
    completion?: AuthCompletion,
  ) => Effect.Effect<Status, NotFoundError | AuthFlowError>
  readonly removeAuth: (mcpName: string) => Effect.Effect<void, AuthFlowError>
  readonly supportsOAuth: (mcpName: string) => Effect.Effect<boolean, NotFoundError>
  readonly hasStoredTokens: (mcpName: string) => Effect.Effect<boolean>
  readonly getAuthStatus: (mcpName: string) => Effect.Effect<AuthStatus>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/MCP") {}

export const use = serviceUse(Service)

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const auth = yield* McpAuth.Service
    const events = yield* EventV2Bridge.Service
    const browser = yield* McpBrowser.Service

    type Transport = StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport

    /**
     * Connect a client via the given transport with resource safety:
     * on failure the transport is closed; on success the caller owns it.
     */
    const connectTransport = Effect.fn("MCP.connectTransport")(function* (transport: Transport, timeout: number) {
      const directory = yield* InstanceState.directory
      return yield* Effect.acquireUseRelease(
        Effect.succeed(transport),
        (t) =>
          Effect.tryPromise({
            try: () => {
              const client = createClient(directory)
              return InstanceActivity.runPromise(() => withTimeout(client.connect(t), timeout)).then(() => client)
            },
            catch: (e) => (e instanceof Error ? e : new Error(String(e))),
          }),
        (t, exit) => (Exit.isFailure(exit) ? Effect.tryPromise(() => t.close()).pipe(Effect.ignore) : Effect.void),
      )
    })

    const DISABLED_RESULT: CreateResult = { status: { status: "disabled" } }

    const connectRemote = Effect.fn("MCP.connectRemote")(function* (
      key: string,
      mcp: ConfigMCPV1.Info & { type: "remote" },
    ) {
      const directory = yield* InstanceState.directory
      const oauthDisabled = mcp.oauth === false
      const oauthConfig = typeof mcp.oauth === "object" ? mcp.oauth : undefined
      const url = remoteURL(mcp.url)
      if (!url) {
        return {
          client: undefined as MCPClient | undefined,
          status: { status: "failed" as const, error: `Invalid MCP URL for "${key}"` },
        }
      }
      let authProvider: McpOAuthProvider | undefined

      if (!oauthDisabled) {
        authProvider = new McpOAuthProvider(
          key,
          mcp.url,
          {
            clientId: oauthConfig?.clientId,
            clientSecret: oauthConfig?.clientSecret,
            scope: oauthConfig?.scope,
            callbackPort: oauthConfig?.callbackPort,
            redirectUri: oauthConfig?.redirectUri,
          },
          {
            onRedirect: async () => {},
          },
          auth,
        )
      }

      const transports: Array<{ name: string; transport: TransportWithAuth }> = [
        {
          name: "StreamableHTTP",
          transport: new StreamableHTTPClientTransport(url, {
            authProvider,
            requestInit: mcp.headers ? { headers: mcp.headers } : undefined,
          }),
        },
        {
          name: "SSE",
          transport: new SSEClientTransport(url, {
            authProvider,
            requestInit: mcp.headers ? { headers: mcp.headers } : undefined,
          }),
        },
      ]

      const connectTimeout = mcp.timeout ?? DEFAULT_TIMEOUT
      let lastStatus: Status | undefined

      for (const { name, transport } of transports) {
        const result = yield* connectTransport(transport, connectTimeout).pipe(
          Effect.map((client) => ({ client, transportName: name })),
          Effect.catch((error) => {
            const lastError = error instanceof Error ? error : new Error(String(error))
            const isAuthError =
              error instanceof UnauthorizedError || (authProvider && lastError.message.includes("OAuth"))

            if (isAuthError) {
              if (lastError.message.includes("registration") || lastError.message.includes("client_id")) {
                lastStatus = {
                  status: "needs_client_registration" as const,
                  error: "Server does not support dynamic client registration. Please provide clientId in config.",
                }
                return events
                  .publish(TuiEvent.ToastShow, {
                    title: "MCP Authentication Required",
                    message: `Server "${key}" requires a pre-registered client ID. Add clientId to your config.`,
                    variant: "warning",
                    duration: 8000,
                  })
                  .pipe(Effect.ignore, Effect.as(undefined))
              } else {
                // A sign-in in progress keeps its own transport and PKCE verifier; a connect only records one
                // for pasting a code when no sign-in has been started.
                if (!externalAuth.active(key) && !pendingOAuthTransports.get(key)?.provider)
                  pendingOAuthTransports.set(key, { directory, transport })
                lastStatus = { status: "needs_auth" as const }
                return events
                  .publish(TuiEvent.ToastShow, {
                    title: "MCP Authentication Required",
                    message: `Server "${key}" requires authentication. Run: opencode mcp auth ${key}`,
                    variant: "warning",
                    duration: 8000,
                  })
                  .pipe(Effect.ignore, Effect.as(undefined))
              }
            }

            lastStatus = { status: "failed" as const, error: lastError.message }
            return Effect.void
          }),
        )
        if (result) return { client: result.client, status: { status: "connected" } as Status }
        // If this was an auth error, stop trying other transports
        if (lastStatus?.status === "needs_auth" || lastStatus?.status === "needs_client_registration") break
      }

      return {
        client: undefined as MCPClient | undefined,
        status: (lastStatus ?? { status: "failed", error: "Unknown error" }) as Status,
      }
    })

    const connectLocal = Effect.fn("MCP.connectLocal")(function* (
      key: string,
      mcp: ConfigMCPV1.Info & { type: "local" },
    ) {
      const [cmd, ...args] = mcp.command
      const baseDir = yield* InstanceState.directory
      const cwd = mcp.cwd ? path.resolve(baseDir, mcp.cwd) : baseDir
      const transport = new StdioClientTransport({
        stderr: "pipe",
        command: cmd,
        args,
        cwd,
        env: {
          ...process.env,
          ...(cmd === "opencode" ? { BUN_BE_BUN: "1" } : {}),
          ...mcp.environment,
        },
      })

      const connectTimeout = mcp.timeout ?? DEFAULT_TIMEOUT
      return yield* connectTransport(transport, connectTimeout).pipe(
        Effect.map((client): { client: MCPClient | undefined; status: Status } => ({
          client,
          status: { status: "connected" },
        })),
        Effect.catch((error): Effect.Effect<{ client: MCPClient | undefined; status: Status }> => {
          const msg = error instanceof Error ? error.message : String(error)
          return Effect.succeed({ client: undefined, status: { status: "failed", error: msg } })
        }),
      )
    })

    const cfgSvc = yield* Config.Service
    const create = Effect.fn("MCP.create")(
      function* (key: string, mcp: ConfigMCPV1.Info) {
        if (mcp.enabled === false) {
          return DISABLED_RESULT
        }

        const sensitive = yield* cfgSvc.mcpHasSecret(key)
        const connected =
          mcp.type === "remote"
            ? yield* connectRemote(key, mcp as ConfigMCPV1.Info & { type: "remote" })
            : yield* connectLocal(key, mcp as ConfigMCPV1.Info & { type: "local" })
        const mcpClient = connected.client
        const status = sensitive && connected.status.status === "failed"
          ? { status: "failed" as const, error: "MCP connection failed for a server using a config secret" }
          : connected.status

        if (!mcpClient) {
          if (status.status !== "connected" && status.status !== "disabled") {
            yield* Effect.logWarning("server unavailable", { key, type: mcp.type, status: status.status })
          }
          return { status } satisfies CreateResult
        }

        return yield* Effect.gen(function* () {
          const listed = mcpClient.getServerCapabilities()?.tools ? yield* McpCatalog.defs(mcpClient, mcp.timeout) : []
          if (!listed) {
            return yield* Effect.fail(new Error("Failed to get tools"))
          }
          return {
            mcpClient,
            status,
            defs: listed,
            instructions: mcpClient.getInstructions()?.trim(),
          } satisfies CreateResult
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.tryPromise(() => mcpClient.close()).pipe(Effect.ignore, Effect.andThen(Effect.failCause(cause))),
          ),
        )
      },
      Effect.map((result): CreateResult => result),
      (effect, key) => effect.pipe(Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
        const error = Cause.squash(cause)
        return Effect.map(cfgSvc.mcpHasSecret(key), (sensitive): CreateResult => ({
          status: {
            status: "failed",
            error: sensitive
              ? "MCP connection failed for a server using a config secret"
              : error instanceof Error ? error.message : String(error),
          },
        }))
      })),
    )

    const descendants = Effect.fnUntraced(
      function* (pid: number) {
        if (process.platform === "win32") return [] as number[]
        const pids: number[] = []
        const queue = [pid]
        for (let index = 0; index < queue.length; index++) {
          const current = queue[index]
          const handle = yield* spawner.spawn(ChildProcess.make("pgrep", ["-P", String(current)], { stdin: "ignore" }))
          const text = yield* Stream.mkString(Stream.decodeText(handle.stdout))
          yield* handle.exitCode
          for (const tok of text.split("\n")) {
            const cpid = parseInt(tok, 10)
            if (!isNaN(cpid) && !pids.includes(cpid)) {
              pids.push(cpid)
              queue.push(cpid)
            }
          }
        }
        return pids
      },
      Effect.scoped,
      Effect.catch(() => Effect.succeed([] as number[])),
    )

    function watch(s: State, name: string, client: MCPClient, bridge: EffectBridge.Shape, timeout?: number) {
      client.onclose = () => {
        if (s.clients[name] !== client) return
        delete s.clients[name]
        delete s.defs[name]
        delete s.instructions[name]
        s.status[name] = { status: "failed", error: "Connection closed" }
        bridge.fork(
          Effect.logWarning("MCP connection closed", { server: name }).pipe(
            Effect.andThen(events.publish(ToolsChanged, { server: name })),
            Effect.ignore,
          ),
        )
      }

      client.setNotificationHandler(LoggingMessageNotificationSchema, (notification) =>
        bridge.promise(serverLog(name, notification.params)),
      )

      if (!client.getServerCapabilities()?.tools) return
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        if (s.clients[name] !== client || s.status[name]?.status !== "connected") return

        const listed = await bridge.promise(InstanceActivity.activity(McpCatalog.defs(client, timeout)))
        if (!listed) return
        if (s.clients[name] !== client || s.status[name]?.status !== "connected") return

        s.defs[name] = listed
        await bridge.promise(events.publish(ToolsChanged, { server: name }).pipe(Effect.ignore))
      })
    }

    function serverLog(name: string, params: LoggingMessageNotification["params"]) {
      const fields = { server: name, logger: params.logger, level: params.level, data: params.data }
      switch (params.level) {
        case "debug":
          return Effect.logDebug("MCP server log", fields)
        case "info":
        case "notice":
          return Effect.logInfo("MCP server log", fields)
        case "warning":
          return Effect.logWarning("MCP server log", fields)
        case "error":
        case "critical":
        case "alert":
        case "emergency":
          return Effect.logError("MCP server log", fields)
      }
    }

    const state = yield* InstanceState.make<State>(
      Effect.fn("MCP.state")(function* () {
        const directory = yield* InstanceState.directory
        const cfg = yield* cfgSvc.get()
        const bridge = yield* EffectBridge.make()
        const config = cfg.mcp ?? {}
        const s: State = {
          config: {},
          status: {},
          clients: {},
          defs: {},
          instructions: {},
        }

        yield* Effect.forEach(
          Object.entries(config),
          ([key, mcp]) =>
            Effect.gen(function* () {
              if (!isMcpConfigured(mcp)) {
                yield* Effect.logError("Ignoring MCP config entry without type", { key })
                return
              }

              if (mcp.enabled === false) {
                s.status[key] = { status: "disabled" }
                return
              }

              const result = yield* create(key, mcp)
              s.status[key] = result.status
              if (result.mcpClient) {
                s.clients[key] = result.mcpClient
                s.defs[key] = result.defs!
                if (result.instructions) s.instructions[key] = result.instructions
                watch(s, key, result.mcpClient, bridge, mcp.timeout)
              }
            }),
          { concurrency: "unbounded" },
        )

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            const clients = Object.values(s.clients)
            s.clients = {}
            s.defs = {}
            s.instructions = {}
            yield* Effect.forEach(
              clients,
              (client) =>
                Effect.gen(function* () {
                  const pid = client.transport instanceof StdioClientTransport ? client.transport.pid : null
                  if (typeof pid === "number") {
                    const pids = yield* descendants(pid)
                    for (const dpid of pids) {
                      try {
                        process.kill(dpid, "SIGTERM")
                      } catch {}
                    }
                  }
                  yield* Effect.tryPromise(() => client.close()).pipe(Effect.ignore)
                }),
              { concurrency: "unbounded" },
            )
            yield* Effect.promise(() => McpPendingAuth.releaseDirectory(pendingOAuthTransports, directory))
            yield* Effect.promise(() => externalAuth.releaseDirectory(directory))
          }),
        )

        return s
      }),
    )

    function closeClient(s: State, name: string) {
      const client = s.clients[name]
      delete s.clients[name]
      delete s.defs[name]
      delete s.instructions[name]
      if (!client) return Effect.void
      return Effect.tryPromise(() => client.close()).pipe(Effect.ignore)
    }

    const storeClient = Effect.fnUntraced(function* (
      s: State,
      name: string,
      client: MCPClient,
      listed: MCPToolDef[],
      instructions: string | undefined,
      timeout?: number,
    ) {
      const bridge = yield* EffectBridge.make()
      const previous = s.clients[name]
      s.status[name] = { status: "connected" }
      s.clients[name] = client
      s.defs[name] = listed
      if (instructions) s.instructions[name] = instructions
      else delete s.instructions[name]
      watch(s, name, client, bridge, timeout)
      if (previous) yield* Effect.tryPromise(() => previous.close()).pipe(Effect.ignore)
      return s.status[name]
    })

    const status = Effect.fn("MCP.status")(function* () {
      const s = yield* InstanceState.get(state)

      const cfg = yield* cfgSvc.get()
      const config = cfg.mcp ?? {}
      const result: Record<string, Status> = {}

      for (const [key, mcp] of Object.entries(config)) {
        if (!isMcpConfigured(mcp)) continue
        result[key] = s.status[key] ?? { status: "disabled" }
      }

      for (const key of Object.keys(s.config)) {
        result[key] = s.status[key] ?? { status: "disabled" }
      }

      return result
    })

    const clients = Effect.fn("MCP.clients")(function* () {
      const s = yield* InstanceState.get(state)
      return s.clients
    })

    const instructions = Effect.fn("MCP.instructions")(function* () {
      const s = yield* InstanceState.get(state)
      return Object.entries(s.instructions)
        .filter(([name]) => s.status[name]?.status === "connected")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, item]) => ({
          name,
          instructions: item,
          tools: (s.defs[name] ?? []).map((tool) => McpCatalog.toolName(name, tool.name)),
        }))
    })

    const createAndStore = Effect.fn("MCP.createAndStore")(function* (name: string, mcp: ConfigMCPV1.Info) {
      const s = yield* InstanceState.get(state)
      const result = yield* create(name, mcp)

      s.status[name] = result.status
      if (!result.mcpClient) {
        yield* closeClient(s, name)
        delete s.clients[name]
        return result.status
      }

      return yield* storeClient(s, name, result.mcpClient, result.defs!, result.instructions, mcp.timeout)
    })

    const add = Effect.fn("MCP.add")(function* (name: string, mcp: ConfigMCPV1.Info) {
      const s = yield* InstanceState.get(state)
      s.config[name] = mcp
      yield* createAndStore(name, mcp)
      return { status: s.status }
    })

    const connect = Effect.fn("MCP.connect")(function* (name: string) {
      const mcp = yield* requireMcpConfig(name)
      yield* createAndStore(name, { ...mcp, enabled: true })
    })

    const disconnect = Effect.fn("MCP.disconnect")(function* (name: string) {
      yield* requireMcpConfig(name)
      const s = yield* InstanceState.get(state)
      yield* closeClient(s, name)
      delete s.clients[name]
      s.status[name] = { status: "disabled" }
    })

    function requestTimeout(s: State, name: string, configured: McpEntry | undefined, fallback?: number) {
      const staticTimeout = configured && isMcpConfigured(configured) ? configured.timeout : undefined
      return s.config[name]?.timeout ?? staticTimeout ?? fallback
    }

    const tools = Effect.fn("MCP.tools")(function* () {
      const result: Record<string, McpTool> = {}
      const s = yield* InstanceState.get(state)

      const cfg = yield* cfgSvc.get()
      const config = cfg.mcp ?? {}
      const defaultTimeout = cfg.experimental?.mcp_timeout

      for (const [clientName, client] of Object.entries(s.clients)) {
        if (s.status[clientName]?.status !== "connected") continue
        const mcpConfig = config[clientName]
        const listed = s.defs[clientName]
        if (!listed) {
          yield* Effect.logWarning("missing cached tools for connected server", { clientName })
          continue
        }
        const timeout = requestTimeout(s, clientName, mcpConfig, defaultTimeout)
        const toolTimeout =
          s.config[clientName]?.tool_timeout ??
          (mcpConfig && isMcpConfigured(mcpConfig) ? mcpConfig.tool_timeout : undefined)
        for (const def of listed) {
          result[McpCatalog.toolName(clientName, def.name)] = {
            def,
            client,
            timeout,
            server: clientName,
            toolTimeout,
          }
        }
      }
      return result
    })

    const toolList = Effect.fn("MCP.toolList")(function* (name: string) {
      yield* requireMcpConfig(name)
      const s = yield* InstanceState.get(state)
      const status = s.status[name]?.status ?? "disabled"
      // Status errors stay out: they can quote the server's configuration.
      if (status !== "connected") return { status } satisfies ToolList
      const listed = s.defs[name]
      // A disconnect drops the list before it has closed the client and changed the status.
      if (!listed) return { status: "disabled" } satisfies ToolList
      return {
        status,
        tools: listed.map((def) => ({
          name: def.name,
          // An absent description must stay absent: the response encoder writes undefined as null.
          ...(def.description === undefined ? {} : { description: def.description }),
          inputSchema: def.inputSchema,
        })),
      } satisfies ToolList
    })

    function collectFromConnected<T extends { name: string }>(
      s: State,
      listFn: (c: Client, timeout?: number) => Promise<T[]>,
      label: string,
      key?: (item: T) => string,
      targetClientName?: string,
    ) {
      return Effect.gen(function* () {
        const cfg = yield* cfgSvc.get()
        return yield* Effect.forEach(
          Object.entries(s.clients).filter(
            ([name]) => s.status[name]?.status === "connected" && (!targetClientName || name === targetClientName),
          ),
          ([clientName, client]) =>
            McpCatalog.fetch(
              clientName,
              client,
              (c) => listFn(c, requestTimeout(s, clientName, cfg.mcp?.[clientName], cfg.experimental?.mcp_timeout)),
              label,
              key,
            ).pipe(Effect.map((items) => Object.entries(items ?? {}))),
          { concurrency: "unbounded" },
        ).pipe(Effect.map((results) => Object.fromEntries<T & { client: string }>(results.flat())))
      })
    }

    const prompts = Effect.fn("MCP.prompts")(function* () {
      return yield* collectFromConnected(yield* InstanceState.get(state), McpCatalog.prompts, "prompts")
    })

    const resources = Effect.fn("MCP.resources")(function* (clientName?: string) {
      return yield* collectFromConnected(
        yield* InstanceState.get(state),
        McpCatalog.resources,
        "resources",
        (resource) => resource.uri,
        clientName,
      )
    })

    const resourceTemplates = Effect.fn("MCP.resourceTemplates")(function* (clientName?: string) {
      return yield* collectFromConnected(
        yield* InstanceState.get(state),
        McpCatalog.resourceTemplates,
        "resource templates",
        (template) => template.uriTemplate,
        clientName,
      )
    })

    const withClient = Effect.fnUntraced(function* <A>(
      clientName: string,
      fn: (client: MCPClient, timeout?: number) => Promise<A>,
      label: string,
      meta?: Record<string, unknown>,
    ) {
      const s = yield* InstanceState.get(state)
      const client = s.clients[clientName]
      if (!client) {
        yield* Effect.logWarning(`client not found for ${label}`, { clientName })
        return undefined
      }
      const cfg = yield* cfgSvc.get()
      return yield* Effect.tryPromise({
        try: () =>
          InstanceActivity.runPromise(() =>
            fn(client, requestTimeout(s, clientName, cfg.mcp?.[clientName], cfg.experimental?.mcp_timeout)),
          ),
        catch: (error) => error,
      }).pipe(
        Effect.tapError((error) =>
          Effect.logError(`failed to ${label}`, {
            clientName,
            ...meta,
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
        Effect.orElseSucceed(() => undefined),
      )
    })

    const getPrompt = Effect.fn("MCP.getPrompt")(function* (
      clientName: string,
      name: string,
      args?: Record<string, string>,
    ) {
      return yield* withClient(
        clientName,
        (client, timeout) => client.getPrompt({ name, arguments: args }, { timeout }),
        "getPrompt",
        { promptName: name },
      )
    })

    const readResource = Effect.fn("MCP.readResource")(function* (clientName: string, resourceUri: string) {
      return yield* withClient(
        clientName,
        (client, timeout) => client.readResource({ uri: resourceUri }, { timeout }),
        "readResource",
        { resourceUri },
      )
    })

    const getMcpConfig = Effect.fnUntraced(function* (mcpName: string) {
      const s = yield* InstanceState.get(state)
      if (s.config[mcpName]) return s.config[mcpName]

      const cfg = yield* cfgSvc.get()
      const mcpConfig = cfg.mcp?.[mcpName]
      if (!mcpConfig || !isMcpConfigured(mcpConfig)) return undefined
      return mcpConfig
    })

    const requireMcpConfig = Effect.fnUntraced(function* (mcpName: string) {
      const mcpConfig = yield* getMcpConfig(mcpName)
      if (!mcpConfig) return yield* new NotFoundError({ name: mcpName })
      return mcpConfig
    })

    const startAuth = Effect.fn("MCP.startAuth")(function* (mcpName: string, options?: AuthStartOptions) {
      const mcpConfig = yield* requireMcpConfig(mcpName)
      const sensitive = yield* cfgSvc.mcpHasSecret(mcpName)
      if (startingOAuth.has(mcpName)) return yield* new AuthFlowError({ message: "OAuth flow already starting" })
      startingOAuth.add(mcpName)
      return yield* Effect.gen(function* () {
        if (mcpConfig.type !== "remote") throw new Error(`MCP server ${mcpName} is not a remote server`)
        if (mcpConfig.oauth === false) throw new Error(`MCP server ${mcpName} has OAuth explicitly disabled`)
        const url = remoteURL(mcpConfig.url)
        if (!url) throw new Error(`Invalid MCP URL for "${mcpName}"`)
        if (externalAuth.active(mcpName)) return yield* new AuthFlowError({ message: "OAuth flow already pending" })
        if (options) {
          const valid = Schema.is(AuthStartOptions)(options)
          if (!valid) return yield* new AuthFlowError({ message: "Invalid external OAuth redirect URI" })
        }
        const directory = yield* InstanceState.directory
        const previous = pendingOAuthTransports.get(mcpName)
        const flow = options ? yield* externalAuth.reserve(mcpName, directory, options.redirectUri) : undefined
        // Nothing expires a sign-in started without callbackMode, so an external one replaces it rather than
        // waiting on a flow its user may have abandoned; only another external flow blocks it, above.
        if (flow) {
          pendingOAuthTransports.delete(mcpName)
          McpOAuthCallback.cancelPending(mcpName)
          if (previous) yield* Effect.tryPromise(() => previous.transport.close()).pipe(Effect.ignore)
        }

        // OAuth config is optional - if not provided, we'll use auto-discovery
        const oauthConfig = typeof mcpConfig.oauth === "object" ? mcpConfig.oauth : undefined

        // A desktop flow's callback listener starts in authenticate or startManualAuth, each waiting for its
        // own state; starting a flow binds nothing, so no listener outlives the flows that wait on it.
        const effectiveRedirectUri = flow?.redirectUri ?? configuredRedirectUri(mcpConfig)

        const oauthState =
          flow?.oauthState ??
          Array.from(crypto.getRandomValues(new Uint8Array(32)))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("")
        if (!flow) yield* auth.updateOAuthState(mcpName, oauthState)
        let capturedUrl: URL | undefined
        const authProvider = new McpOAuthPendingProvider(
          mcpName,
          mcpConfig.url,
          {
            clientId: oauthConfig?.clientId,
            clientSecret: oauthConfig?.clientSecret,
            scope: oauthConfig?.scope,
            redirectUri: effectiveRedirectUri,
          },
          {
            oauthState: flow?.oauthState,
            onRedirect: async (url) => {
              capturedUrl = url
            },
          },
          auth,
        )

        const transport = new StreamableHTTPClientTransport(url, {
          authProvider,
          requestInit: flow
            ? { headers: mcpConfig.headers, signal: flow.abort.signal }
            : mcpConfig.headers
              ? { headers: mcpConfig.headers }
              : undefined,
        })
        if (flow) {
          flow.transport = transport
          flow.provider = authProvider
        }

        return yield* Effect.tryPromise({
          try: () =>
            InstanceActivity.runPromise(async () => {
              const client = createClient(directory)
              await client.connect(transport)
              await authProvider.commit()
              return { authorizationUrl: "", oauthState, client } satisfies AuthResult
            }),
          catch: (error) => error,
        }).pipe(
          Effect.catch((error) => {
            if (error instanceof UnauthorizedError && capturedUrl) {
              if (flow) {
                return externalAuth.ready(mcpName, flow).pipe(
                  Effect.as({
                    authorizationUrl: capturedUrl.toString(),
                    oauthState,
                    callbackMode: "external" as const,
                    expiresAt: flow.expiresAt,
                  }),
                )
              }
              McpOAuthCallback.cancelPending(mcpName)
              pendingOAuthTransports.set(mcpName, { directory, transport, provider: authProvider })
              return Effect.succeed({ authorizationUrl: capturedUrl.toString(), oauthState } satisfies AuthResult)
            }
            return flow || sensitive ? Effect.fail(new AuthFlowError({ message: "OAuth start failed" })) : Effect.die(error)
          }),
          Effect.flatMap((result) =>
            Effect.gen(function* () {
              if (!flow || !("client" in result) || !result.client) return result
              const listed = result.client.getServerCapabilities()?.tools
                ? yield* McpCatalog.defs(result.client, mcpConfig.timeout)
                : []
              if (!listed) return yield* new AuthFlowError({ message: "Failed to get tools" })
              yield* storeClient(
                yield* InstanceState.get(state),
                mcpName,
                result.client,
                listed,
                result.client.getInstructions()?.trim(),
                mcpConfig.timeout,
              )
              flow.transport = undefined
              return {
                authorizationUrl: "",
                oauthState,
                callbackMode: "external" as const,
                expiresAt: flow.expiresAt,
                status: "connected" as const,
              }
            }),
          ),
          Effect.onExit((exit) =>
            flow && (Exit.isFailure(exit) || flow.phase === "starting")
              ? Effect.promise(() => externalAuth.release(mcpName, flow))
              : Effect.void,
          ),
        )
      }).pipe(
        Effect.map((result): AuthResult => result),
        Effect.ensuring(
          Effect.sync(() => {
            startingOAuth.delete(mcpName)
          }),
        ),
      )
    })

    const authenticate = Effect.fn("MCP.authenticate")(function* (
      mcpName: string,
      onAuthorization?: (authorizationUrl: string) => void,
    ) {
      const result = yield* startAuth(mcpName)
      if (!result.authorizationUrl) {
        const client = "client" in result ? result.client : undefined
        const mcpConfig = yield* requireMcpConfig(mcpName).pipe(
          Effect.tapError(() => Effect.tryPromise(() => client?.close() ?? Promise.resolve()).pipe(Effect.ignore)),
        )

        const listed = client
          ? client.getServerCapabilities()?.tools
            ? yield* McpCatalog.defs(client, mcpConfig.timeout)
            : []
          : undefined
        if (!client || !listed) {
          yield* Effect.tryPromise(() => client?.close() ?? Promise.resolve()).pipe(Effect.ignore)
          return { status: "failed", error: "Failed to get tools" } satisfies Status
        }

        const s = yield* InstanceState.get(state)
        yield* auth.clearOAuthState(mcpName)
        return yield* storeClient(s, mcpName, client, listed, client.getInstructions()?.trim(), mcpConfig.timeout)
      }

      const mcpConfig = yield* requireMcpConfig(mcpName)
      const { code: callbackPromise } = yield* Effect.promise(() =>
        McpOAuthCallback.listenFor(result.oauthState, mcpName, configuredRedirectUri(mcpConfig)),
      )
      onAuthorization?.(result.authorizationUrl)

      yield* browser.open(result.authorizationUrl).pipe(
        Effect.catch(() => {
          return events.publish(BrowserOpenFailed, { mcpName, url: result.authorizationUrl }).pipe(Effect.ignore)
        }),
      )

      const code = yield* Effect.promise(() => callbackPromise)

      const storedState = yield* auth.getOAuthState(mcpName)
      if (storedState !== result.oauthState) {
        yield* auth.clearOAuthState(mcpName)
        throw new Error("OAuth state mismatch - potential CSRF attack")
      }
      yield* auth.clearOAuthState(mcpName)
      return yield* finishAuth(mcpName, code)
    })

    // A sign-in started without callbackMode (Portal's manual flow, Vibeterm's MCP screen) also waits on the
    // desktop redirect for its own state, so a browser on this machine finishes it as authenticate's does,
    // while a browser elsewhere still pastes the code. The wait ends with the flow: its callback, a pasted
    // code, a newer start, removeAuth, or the callback timeout.
    const startManualAuth = Effect.fn("MCP.startManualAuth")(function* (mcpName: string, options?: AuthStartOptions) {
      const result = yield* startAuth(mcpName, options)
      if (options || !result.authorizationUrl) return result
      const mcpConfig = yield* requireMcpConfig(mcpName)
      const { code } = yield* Effect.promise(() =>
        McpOAuthCallback.listenFor(result.oauthState, mcpName, configuredRedirectUri(mcpConfig)),
      )
      // Settled here, not in the fiber: a newer start can end the wait before that fiber first runs.
      const callback = code.then(
        (authorizationCode) => ({ authorizationCode }),
        (error: unknown) => ({ error }),
      )
      yield* Effect.promise(() => callback).pipe(
        Effect.flatMap((outcome) =>
          "error" in outcome
            ? Effect.logDebug("MCP sign-in stopped waiting for its browser callback", { mcpName, error: outcome.error })
            : finishAuth(mcpName, outcome.authorizationCode).pipe(
                Effect.flatMap((status) =>
                  status.status === "connected"
                    ? events.publish(ToolsChanged, { server: mcpName })
                    : Effect.logWarning("MCP sign-in from the browser callback did not connect", { mcpName, status }),
                ),
              ),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("MCP sign-in from the browser callback failed", { mcpName, cause }),
        ),
        InstanceActivity.activity,
        Effect.forkDetach,
      )
      return result
    })

    const finishAuth = Effect.fn("MCP.finishAuth")(function* (
      mcpName: string,
      authorizationCode: string | undefined,
      completion?: AuthCompletion,
    ) {
      yield* requireMcpConfig(mcpName)
      const directory = yield* InstanceState.directory
      if (externalAuth.active(mcpName) || completion?.state !== undefined || completion?.error !== undefined) {
        if ((!authorizationCode && !completion?.error) || (authorizationCode && completion?.error))
          return yield* new AuthFlowError({ message: "OAuth callback requires code or error" })
        const flow = yield* externalAuth.claim(mcpName, directory, completion?.state)
        return yield* Effect.gen(function* () {
          if (completion?.error) return { status: "failed", error: "OAuth authorization denied" } satisfies Status
          if (!authorizationCode) return yield* new AuthFlowError({ message: "OAuth callback requires code" })
          const transport = flow.transport
          const provider = flow.provider
          if (!transport || !provider) return yield* new AuthFlowError({ message: "OAuth flow no longer available" })
          const exchanged = yield* Effect.tryPromise(() =>
            InstanceActivity.runPromise(async () => {
              await transport.finishAuth(authorizationCode)
              if (!externalAuth.owns(mcpName, flow)) throw new AuthFlowError({ message: "OAuth flow no longer owned" })
              await provider.commit()
            }),
          ).pipe(Effect.result)
          if (exchanged._tag === "Failure")
            return { status: "failed", error: "OAuth completion failed" } satisfies Status
          const config = yield* requireMcpConfig(mcpName)
          const result = yield* createAndStore(mcpName, { ...config, enabled: true })
          if (result.status !== "failed") return result
          const failure = { status: "failed", error: "MCP connection failed after OAuth" } as const
          const s = yield* InstanceState.get(state)
          s.status[mcpName] = failure
          return failure
        }).pipe(Effect.ensuring(Effect.promise(() => externalAuth.release(mcpName, flow))))
      }
      const pending = pendingOAuthTransports.get(mcpName)
      if (!pending) return yield* new AuthFlowError({ message: "No pending manual OAuth flow" })
      if (pending.directory !== directory) return yield* new AuthFlowError({ message: "Invalid OAuth callback owner" })
      if (!authorizationCode) return yield* new AuthFlowError({ message: "OAuth callback requires code" })
      const sensitive = yield* cfgSvc.mcpHasSecret(mcpName)

      const error = yield* Effect.promise(() =>
        InstanceActivity.runPromise(async () => {
          const error = await pending.transport.finishAuth(authorizationCode).then(
            () => undefined,
            (error: unknown) => (sensitive ? "" : error instanceof Error ? error.message : String(error)),
          )
          if (error !== undefined) return error
          await pending.provider?.commit()
          // The sign-in is over once committed, even when this request was interrupted meanwhile, so it stops
          // waiting for a browser callback - unless a newer start has replaced it.
          if (pendingOAuthTransports.get(mcpName) === pending) McpOAuthCallback.cancelPending(mcpName)
          return undefined
        }),
      )

      if (error !== undefined) {
        return { status: "failed", error: sensitive ? "OAuth completion failed" : `OAuth completion failed: ${error}` } satisfies Status
      }

      yield* auth.clearCodeVerifier(mcpName)
      pendingOAuthTransports.delete(mcpName)

      const mcpConfig = yield* requireMcpConfig(mcpName)

      return yield* createAndStore(mcpName, { ...mcpConfig, enabled: true })
    })

    const removeAuth = Effect.fn("MCP.removeAuth")(function* (mcpName: string) {
      yield* externalAuth.cancel(mcpName, yield* InstanceState.directory)
      yield* auth.remove(mcpName)
      McpOAuthCallback.cancelPending(mcpName)
      pendingOAuthTransports.delete(mcpName)
    })

    const supportsOAuth = Effect.fn("MCP.supportsOAuth")(function* (mcpName: string) {
      const mcpConfig = yield* requireMcpConfig(mcpName)
      return mcpConfig.type === "remote" && mcpConfig.oauth !== false
    })

    const hasStoredTokens = Effect.fn("MCP.hasStoredTokens")(function* (mcpName: string) {
      const entry = yield* auth.get(mcpName)
      return !!entry?.tokens
    })

    const getAuthStatus = Effect.fn("MCP.getAuthStatus")(function* (mcpName: string) {
      const runtimeConfig = (yield* InstanceState.has(state))
        ? (yield* InstanceState.get(state)).config[mcpName]
        : undefined
      const mcpConfig = runtimeConfig ?? (yield* cfgSvc.get()).mcp?.[mcpName]
      if (!mcpConfig || !isMcpConfigured(mcpConfig) || mcpConfig.type !== "remote") return "not_authenticated"
      const entry = yield* auth.getForUrl(mcpName, mcpConfig.url)
      if (!entry?.tokens) return "not_authenticated"
      if (entry.tokens.expiresAt && entry.tokens.expiresAt < Date.now() / 1000) return "expired"
      return "authenticated"
    })

    return Service.of({
      status: () => InstanceActivity.activity(status()),
      clients: () => InstanceActivity.activity(clients()),
      instructions: () => InstanceActivity.activity(instructions()),
      tools: () => InstanceActivity.activity(tools()),
      toolList: (...args) => InstanceActivity.activity(toolList(...args)),
      prompts: () => InstanceActivity.activity(prompts()),
      resources: (...args) => InstanceActivity.activity(resources(...args)),
      resourceTemplates: (...args) => InstanceActivity.activity(resourceTemplates(...args)),
      add: (...args) => InstanceActivity.activity(add(...args)),
      connect: (...args) => InstanceActivity.activity(connect(...args)),
      disconnect: (...args) => InstanceActivity.activity(disconnect(...args)),
      getPrompt: (...args) => InstanceActivity.activity(getPrompt(...args)),
      readResource: (...args) => InstanceActivity.activity(readResource(...args)),
      startAuth: (...args) => InstanceActivity.activity(startManualAuth(...args)),
      authenticate: (...args) => InstanceActivity.activity(authenticate(...args)),
      finishAuth: (...args) => InstanceActivity.activity(finishAuth(...args)),
      removeAuth: (...args) => InstanceActivity.activity(removeAuth(...args)),
      supportsOAuth: (...args) => InstanceActivity.activity(supportsOAuth(...args)),
      hasStoredTokens: (...args) => InstanceActivity.activity(hasStoredTokens(...args)),
      getAuthStatus: (...args) => InstanceActivity.activity(getAuthStatus(...args)),
    })
  }),
)

export type AuthStatus = "authenticated" | "expired" | "not_authenticated"

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [CrossSpawnSpawner.node, McpAuth.node, EventV2Bridge.node, Config.node, McpBrowser.node],
})

export * as MCP from "."
