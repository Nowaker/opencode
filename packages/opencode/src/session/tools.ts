import { Agent } from "@/agent/agent"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { AppProcess } from "@opencode-ai/core/process"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { MCP } from "@/mcp"
import { McpCatalog } from "@/mcp/catalog"
import { Permission } from "@/permission"
import { Tool } from "@/tool/tool"
import { ToolJsonSchema } from "@/tool/json-schema"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import { ToolTimeout } from "@/tool/timeout"
import { ShellID } from "@/tool/shell/id"
import { FOREGROUND_ATTEMPT, ForegroundResultOwner } from "@/tool/shell/foreground"
import { ToolBackground } from "@/tool/background"
import { SessionAbort } from "./abort"
import { Config } from "@/config/config"

import { Plugin } from "@/plugin"
import type { TaskPromptOps } from "@/tool/task"
import { type Tool as AITool, tool, jsonSchema, type ToolExecutionOptions, asSchema } from "ai"
import { Clock, Duration, Effect } from "effect"
import { MessageV2 } from "./message-v2"
import { Session } from "./session"
import { SessionProcessor } from "./processor"
import { PartID } from "./schema"
import { EffectBridge } from "@/effect/bridge"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { isRecord } from "@/util/record"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { OwnerQuiescence } from "@/owner/quiescence"

const MCP_RESOURCE_TOOLS = {
  list: "list_mcp_resources",
  listTemplates: "list_mcp_resource_templates",
  read: "read_mcp_resource",
} as const
const MAX_MCP_RESOURCE_BLOB_BYTES = 10 * 1024 * 1024
export const SNAPSHOT_WAIT_LIMIT = "2 minutes"
const SNAPSHOT_WAIT_LIMIT_MS = Duration.toMillis(SNAPSHOT_WAIT_LIMIT)
const SUPPORTED_MCP_RESOURCE_ATTACHMENT_MIMES = new Set([
  "application/pdf",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
])

// They end with the subagent they wait for, which a stop of the parent's turn also stops.
const WAITS_FOR_SUBAGENT = new Set(["task", "call_omo_agent"])

type Progress = { title?: string; metadata: Record<string, unknown> }
type Call = ToolTimeout.Call & { readonly progress: Progress }

class SnapshotWaitTimeout extends Error {
  override readonly name = "SnapshotWaitTimeout"

  constructor() {
    super(`Snapshot preflight timed out after ${SNAPSHOT_WAIT_LIMIT}; the tool was not started`)
  }
}

export const resolve = Effect.fn("SessionTools.resolve")(function* (input: {
  readonly autoSwitch?: import("@opencode-ai/plugin").AutoSwitchContext
  readonly sourcePermission?: PermissionV1.Ruleset
  agent: Agent.Info
  model: Provider.Model
  session: Session.Info
  processor: Pick<SessionProcessor.Handle, "message" | "updateToolCall" | "completeToolCall" | "foregroundResult" | "waitForSnapshots" | "skipSnapshot">
  bypassAgentCheck: boolean
  messages: SessionV1.WithParts[]
  promptOps: TaskPromptOps
  /** Lets calls move to the background. A subagent has none: it could end its turn before their results are there. */
  background?: ToolBackground.Host
}) {
  const tools: Record<string, AITool> = {}
  const switchedAgent = input.autoSwitch && input.autoSwitch.preferred.agent !== input.autoSwitch.effective.agent
  if (switchedAgent && !input.sourcePermission) return tools
  const ruleset = Permission.merge(input.agent.permission, input.session.permission ?? [])
  const ceiling = input.sourcePermission && [input.sourcePermission, input.agent.permission, ruleset]
  const blanket = ceiling?.map((rules): PermissionV1.Rule[] => [
    { permission: "*", pattern: "*", action: "deny" },
    ...rules
      .filter((rule) => rule.pattern === "*")
      .map((rule): PermissionV1.Rule => ({ ...rule, action: rule.action === "allow" ? "allow" : "deny" })),
  ])
  const exposed = (id: string) => {
    if (!blanket) return true
    // These build their own catalog outside this ceiling, or change the agent. A subtask doesn't: its power comes from
    // its own agent, at home as well, so it takes only that both agents and the session may start one.
    if (id === "execute" || id === "plan_exit") return false
    return blanket.every((rules) => !Permission.disabled([id], rules).has(id))
  }
  const run = yield* EffectBridge.make()
  const plugin = yield* Plugin.Service
  const permission = yield* Permission.Service
  const registry = yield* ToolRegistry.Service
  const mcp = yield* MCP.Service
  const truncate = yield* Truncate.Service
  const flags = yield* RuntimeFlags.Service
  const config = yield* Config.Service
  const cfg = yield* config.get()
  const limits = cfg.tool_timeout
  const abort = yield* SessionAbort.Current
  const movable = ToolBackground.enabled(cfg)
  const routeContext = input.autoSwitch ? { autoSwitch: input.autoSwitch } : {}

  // Only the waiter races this deadline; the processor still owns the snapshot
  // fibers. Snapshot wait time does not count toward the tool's execution limit.
  const beforeWrite = Effect.fnUntraced(function* (tool: string, callID: string, call: ToolTimeout.Call, attempt?: object) {
    const started = yield* Clock.currentTimeNanos
    const snapshotWaitStartedAt = yield* Clock.currentTimeMillis
    const ids = { sessionID: input.session.id, messageID: input.processor.message.id, callID, tool }
    const phase = (engine: SessionProcessor.ToolEnginePhase) =>
      input.processor.updateToolCall(
        callID,
        (part) => {
          if (call.signal.aborted || (part.state.status !== "pending" && part.state.status !== "running")) return part
          return { ...part, state: { ...part.state, metadata: { ...part.state.metadata, engine } } }
        },
        tool,
        attempt,
      )
    const source = input.processor.waitForSnapshots
    const snapshots =
      typeof source === "function" ? source(call.signal) : { wait: source, failed: undefined, confirm: Effect.void }
    const waitingEngine = { phase: "waiting-for-snapshot", snapshotWaitStartedAt } as const
    const wait = snapshots.wait.pipe(Effect.catch((failure) => Effect.succeed(failure)))
    yield* call.hold(
      Effect.gen(function* () {
        let waiting = phase(waitingEngine).pipe(Effect.andThen(wait))
        while (true) {
          const elapsed = Duration.toMillis(Duration.nanos((yield* Clock.currentTimeNanos) - started))
          const outcome = yield* Effect.raceFirst(
            AppProcess.waitForAbort(call.signal),
            Effect.gen(function* () {
              const waited = yield* waiting.pipe(
                Effect.timeoutOrElse({
                  duration: Math.max(0, SNAPSHOT_WAIT_LIMIT_MS - elapsed),
                  orElse: () => Effect.succeed("timeout" as const),
                }),
              )
              return waited === undefined ? yield* snapshots.confirm : waited
            }),
          )
          waiting = wait
          if (call.signal.aborted) return yield* Effect.fail(AppProcess.abortError(call.signal))
          if (outcome === "retry") continue
          const executionStartedAt = yield* Clock.currentTimeMillis
          const snapshotWaitMs = Math.max(0, executionStartedAt - snapshotWaitStartedAt)
          const failure = typeof outcome === "object" ? outcome : undefined
          if (failure || outcome === "timeout" || outcome === "skipped") {
            const engine = { phase: "running", snapshot: "skipped", snapshotWaitMs, executionStartedAt } as const
            const mark = phase(engine).pipe(Effect.map((part) => part?.state.metadata?.engine === engine))
            const unmark = input.processor
              .updateToolCall(
                callID,
                (part) => {
                  const metadata = part.state.metadata
                  const current: unknown = metadata?.engine
                  if (
                    !isRecord(current) ||
                    current.phase !== engine.phase ||
                    current.snapshot !== engine.snapshot ||
                    current.executionStartedAt !== engine.executionStartedAt ||
                    current.snapshotWaitMs !== engine.snapshotWaitMs
                  ) return part
                  return { ...part, state: { ...part.state, metadata: { ...metadata, engine: waitingEngine } } }
                },
                undefined,
                attempt,
              )
              .pipe(Effect.asVoid)
            const skip = input.processor.skipSnapshot
            const marked = skip
              ? yield* skip(call.signal, mark, {
                  failed: () => snapshots.failed?.() ?? !!failure,
                  retryIfRecovered: !!failure,
                  unmark,
                })
              : false
            if (call.signal.aborted) return yield* Effect.fail(AppProcess.abortError(call.signal))
            if (marked === "retry") continue
            if (!marked) return yield* Effect.fail(failure ?? new SnapshotWaitTimeout())
            yield* Effect.logWarning("tool snapshot skipped; file undo unavailable", { ...ids, duration_ms: snapshotWaitMs })
            return
          }
          yield* phase({ phase: "running", snapshotWaitMs, executionStartedAt })
          yield* Effect.logInfo("tool snapshot wait released", { ...ids, duration_ms: snapshotWaitMs })
          return
        }
      }).pipe(
        Effect.tapError((error) =>
          Effect.gen(function* () {
            const duration_ms = Math.max(0, (yield* Clock.currentTimeMillis) - snapshotWaitStartedAt)
            if (call.signal.aborted) return yield* Effect.logInfo("tool snapshot wait aborted", { ...ids, duration_ms })
            const outcome = error instanceof SnapshotWaitTimeout ? "timeout" : "snapshot-failed"
            yield* Effect.logWarning("tool snapshot wait failed", { ...ids, duration_ms, outcome })
          }),
        ),
      ),
    )
  })

  // Every tool call runs under a hard time limit; see ToolTimeout.resolve for
  // how a call's limit is chosen.
  const guard = <A extends ToolBackground.Output, E>(
    args: unknown,
    options: ToolExecutionOptions,
    limit: {
      tool: string
      declared?: ToolTimeout.Limit
      call?: number
      readOnly?: boolean
      background?: false
      /** It only looks something up, but waits for the file snapshot like any other call. */
      lookup?: boolean
      /** Stopping the turn stops it, although it can change files. */
      subagent?: boolean
      attempt?: object
    },
    execute: (call: Call) => Effect.Effect<A, E>,
  ): Promise<A | ToolBackground.Moved> => {
    const resolved = ToolTimeout.resolve({ ...limit, config: limits })
    const progress: Progress = { metadata: {} }
    const start = (signal: AbortSignal | undefined, clock?: ToolBackground.Clock) =>
      ToolTimeout.run(resolved, signal, (timed) => {
        const call = {
          ...timed,
          progress,
          hold: <A, E, R>(effect: Effect.Effect<A, E, R>) => timed.hold(clock ? clock.hold(effect) : effect),
        }
        return run.fork(
          Effect.gen(function* () {
            if (call.signal.aborted) return yield* Effect.fail(AppProcess.abortError(call.signal))
            if (!limit.readOnly) yield* beforeWrite(limit.tool, options.toolCallId, call, limit.attempt)
            if (call.signal.aborted) return yield* Effect.fail(AppProcess.abortError(call.signal))
            clock?.start()
            return yield* execute(call)
          }),
        )
      })
    const host = input.background
    // bash moves its own commands, and stops them with the turn.
    if (!host || !movable || limit.tool === ShellID.ToolID) return start(options.abortSignal)
    return run.promise(
      ToolBackground.supervise({
        host,
        run: abort,
        call: {
          tool: limit.tool,
          args: toRecord(args),
          sessionID: input.session.id,
          messageID: input.processor.message.id,
          callID: options.toolCallId,
        },
        times: ToolBackground.times(cfg, { id: limit.tool, background: limit.background }),
        limit: resolved.ms,
        timeout: cfg.tool_background?.timeout,
        stops: !!limit.readOnly || !!limit.lookup || !!limit.subagent,
        changes: !limit.readOnly && !limit.lookup,
        parent: options.abortSignal,
        work: start,
        progress: () => progress,
        store: (output) => input.processor.completeToolCall(options.toolCallId, output),
        report: (metadata) => updateMetadata({}, options, { metadata }).pipe(Effect.asVoid),
        write: truncate.write,
      }),
    )
  }

  const updateMetadata = (
    args: Record<string, unknown>,
    options: ToolExecutionOptions,
    val: { title?: string; metadata?: Record<string, unknown> },
    attempt?: object,
  ) =>
    input.processor.updateToolCall(
      options.toolCallId,
      (match) => {
        if (match.state.status !== "running" && match.state.status !== "pending") return match
        const engine = match.state.metadata?.engine
        return {
          ...match,
          state: {
            title: val.title ?? (match.state.status === "running" ? match.state.title : undefined),
            metadata: { ...match.state.metadata, ...val.metadata, ...(engine !== undefined && { engine }) },
            status: "running",
            input: match.state.status === "running" ? match.state.input : args,
            time: match.state.status === "running" ? match.state.time : { start: Date.now() },
          },
        }
      },
      undefined,
      attempt,
    )

  const context = (
    args: Record<string, unknown>,
    options: ToolExecutionOptions,
    call: Call,
    attempt?: object,
  ): Tool.Context => ({
    sessionID: input.session.id,
    abort: call.signal,
    messageID: input.processor.message.id,
    callID: options.toolCallId,
    extra: { model: input.model, bypassAgentCheck: !ceiling && input.bypassAgentCheck, promptOps: input.promptOps },
    agent: input.agent.name,
    ...(input.autoSwitch && { autoSwitch: input.autoSwitch }),
    messages: input.messages,
    metadata: (val) => {
      if (val.title !== undefined) call.progress.title = val.title
      Object.assign(call.progress.metadata, val.metadata)
      return updateMetadata(args, options, val, attempt).pipe(Effect.asVoid)
    },
    hold: call.hold,
    ask: (req) => {
      if (ceiling) {
        // Permission.ask appends remembered approvals. Only decisions allowed by every policy may run here.
        const allowed =
          req.patterns.length > 0 &&
          req.patterns.every((pattern) =>
            ceiling.every((rules) => Permission.evaluate(req.permission, pattern, rules).action === "allow"),
          )
        if (allowed) return Effect.void
        return Effect.die(
          new PermissionV1.DeniedError({ ruleset: [{ permission: req.permission, pattern: "*", action: "deny" }] }),
        )
      }
      return call.hold(
        permission
          .ask({
            ...req,
            sessionID: input.session.id,
            tool: { messageID: input.processor.message.id, callID: options.toolCallId },
            ruleset,
          })
          .pipe(Effect.orDie),
      )
    },
  })

  const shellDue = ToolBackground.shellDue(input.background, ToolBackground.times(cfg, { id: ShellID.ToolID }))
  for (const item of yield* registry.tools({
    modelID: ModelV2.ID.make(input.model.api.id),
    providerID: input.model.providerID,
    agent: input.agent,
    permission: input.session.permission,
  })) {
    if (!exposed(item.id)) continue
    const schema = ProviderTransform.schema(input.model, ToolJsonSchema.fromTool(item))
    tools[item.id] = tool({
      description: item.description,
      inputSchema: jsonSchema(schema),
      execute(args, options) {
        const marker = FOREGROUND_ATTEMPT in options ? options[FOREGROUND_ATTEMPT] : undefined
        const attempt = typeof marker === "object" && marker !== null ? marker : undefined
        const limit = {
          tool: item.id,
          declared: item.timeout === undefined ? undefined : { ms: item.timeout, source: "tool default" },
          call: item.callTimeout?.(toRecord(args)),
          readOnly: item.readOnly,
          background: item.background,
          subagent: WAITS_FOR_SUBAGENT.has(item.id),
          attempt,
        }
        const owner = attempt
          ? input.processor.foregroundResult?.({ callID: options.toolCallId, input: toRecord(args), attempt })
          : undefined
        const execution = guard(args, options, limit, (call) =>
          Effect.gen(function* () {
            const ctx = context(args, options, call, attempt)
            yield* plugin.trigger(
              "tool.execute.before",
              { tool: item.id, sessionID: ctx.sessionID, callID: ctx.callID, ...routeContext },
              { args },
            )
            const work = item
              .execute(args, ctx)
              .pipe(Effect.provideService(ToolBackground.Due, shellDue))
            const result = yield* (owner
              ? work.pipe(Effect.provideService(ForegroundResultOwner, { ...owner, signal: call.signal }))
              : work)
            const output = {
              ...result,
              attachments: result.attachments?.map((attachment) => ({
                ...attachment,
                id: PartID.ascending(),
                sessionID: ctx.sessionID,
                messageID: input.processor.message.id,
              })),
            }
            yield* plugin.trigger(
              "tool.execute.after",
              { tool: item.id, sessionID: ctx.sessionID, callID: ctx.callID, args, ...routeContext },
              output,
            )
            if (options.abortSignal?.aborted) {
              yield* (owner
                ? owner.completeUnclaimed(output)
                : input.processor.completeToolCall(options.toolCallId, output))
            }
            return output
          }),
        )
        if (!owner) return execution
        // Stage only after the tool timeout has accepted the post-hook result, before returning it to the stream.
        return execution.then(
          (output) => {
            owner.stage(output)
            return output
          },
          (error) => {
            owner.release()
            throw error
          },
        )
      },
    })
  }

  const hasMcpResourceServer = Object.values(yield* mcp.clients()).some(
    (client) => !!client.getServerCapabilities()?.resources,
  )
  if (hasMcpResourceServer) {
    tools[MCP_RESOURCE_TOOLS.list] = tool({
      description:
        "Lists resources provided by connected MCP servers. Resources provide context such as files, database schemas, or application-specific information.",
      inputSchema: jsonSchema(
        ProviderTransform.schema(input.model, {
          type: "object",
          properties: {
            server: {
              type: "string",
              description: "Optional MCP server name. When omitted, lists resources from every connected server.",
            },
          },
          additionalProperties: false,
        }),
      ),
      execute(args, opts) {
        return guard(args, opts, { tool: MCP_RESOURCE_TOOLS.list, lookup: true }, (call) =>
          Effect.gen(function* () {
            const parsed = parseListMcpResourcesArgs(args)
            const ctx = context(toRecord(args), opts, call)
            const clients = yield* mcp.clients()
            const resourceServers = Object.entries(clients)
              .filter((entry) => !!entry[1].getServerCapabilities()?.resources)
              .map((entry) => entry[0])
              .sort((a, b) => a.localeCompare(b))
            if (parsed.server && !resourceServers.includes(parsed.server)) {
              throw new Error(
                resourceServers.length === 0
                  ? `MCP server "${parsed.server}" does not support resources`
                  : `MCP server "${parsed.server}" does not support resources. Available resource servers: ${resourceServers.join(", ")}`,
              )
            }
            const permissionPatterns = parsed.server
              ? [`mcp:${parsed.server}:*`]
              : resourceServers.map((server) => `mcp:${server}:*`)
            yield* plugin.trigger(
              "tool.execute.before",
              { tool: MCP_RESOURCE_TOOLS.list, sessionID: ctx.sessionID, callID: opts.toolCallId, ...routeContext },
              { args },
            )
            yield* ctx.ask({
              permission: "read",
              metadata: parsed.server ? { server: parsed.server } : {},
              patterns: permissionPatterns,
              always: permissionPatterns,
            })

            const resources = Object.values(yield* mcp.resources(parsed.server))
            const filtered = resources
              .filter((resource) => !parsed.server || resource.client === parsed.server)
              .toSorted((a, b) =>
                (a.client + "\u0000" + a.name + "\u0000" + a.uri).localeCompare(
                  b.client + "\u0000" + b.name + "\u0000" + b.uri,
                ),
              )
            const content = JSON.stringify({ resources: filtered.map(formatMcpResource) }, null, 2)
            const truncated = yield* truncate.output(content, {}, input.agent)
            const output = {
              title: parsed.server ? `MCP resources: ${parsed.server}` : "MCP resources",
              metadata: {
                count: filtered.length,
                servers: resourceServers,
                ...(parsed.server ? { server: parsed.server } : {}),
                truncated: truncated.truncated,
                ...(truncated.truncated && { outputPath: truncated.outputPath }),
              },
              output: truncated.content,
            }
            yield* plugin.trigger(
              "tool.execute.after",
              {
                tool: MCP_RESOURCE_TOOLS.list,
                sessionID: ctx.sessionID,
                callID: opts.toolCallId,
                args,
                ...routeContext,
              },
              output,
            )
            if (opts.abortSignal?.aborted) {
              yield* input.processor.completeToolCall(opts.toolCallId, output)
            }
            return output
          }),
        )
      },
    })

    tools[MCP_RESOURCE_TOOLS.listTemplates] = tool({
      description:
        "Lists resource templates provided by connected MCP servers. Resource templates are parameterized resources that can be read after filling in their URI template.",
      inputSchema: jsonSchema(
        ProviderTransform.schema(input.model, {
          type: "object",
          properties: {
            server: {
              type: "string",
              description:
                "Optional MCP server name. When omitted, lists resource templates from every connected server.",
            },
          },
          additionalProperties: false,
        }),
      ),
      execute(args, opts) {
        return guard(args, opts, { tool: MCP_RESOURCE_TOOLS.listTemplates, lookup: true }, (call) =>
          Effect.gen(function* () {
            const parsed = parseListMcpResourcesArgs(args)
            const ctx = context(toRecord(args), opts, call)
            const clients = yield* mcp.clients()
            const resourceServers = Object.entries(clients)
              .filter((entry) => !!entry[1].getServerCapabilities()?.resources)
              .map((entry) => entry[0])
              .sort((a, b) => a.localeCompare(b))
            if (parsed.server && !resourceServers.includes(parsed.server)) {
              throw new Error(
                resourceServers.length === 0
                  ? `MCP server "${parsed.server}" does not support resources`
                  : `MCP server "${parsed.server}" does not support resources. Available resource servers: ${resourceServers.join(", ")}`,
              )
            }
            const permissionPatterns = parsed.server
              ? [`mcp:${parsed.server}:*`]
              : resourceServers.map((server) => `mcp:${server}:*`)
            yield* plugin.trigger(
              "tool.execute.before",
              {
                tool: MCP_RESOURCE_TOOLS.listTemplates,
                sessionID: ctx.sessionID,
                callID: opts.toolCallId,
                ...routeContext,
              },
              { args },
            )
            yield* ctx.ask({
              permission: "read",
              metadata: parsed.server ? { server: parsed.server } : {},
              patterns: permissionPatterns,
              always: permissionPatterns,
            })

            const templates = Object.values(yield* mcp.resourceTemplates(parsed.server))
            const filtered = templates
              .filter((template) => !parsed.server || template.client === parsed.server)
              .toSorted((a, b) =>
                (a.client + "\u0000" + a.name + "\u0000" + a.uriTemplate).localeCompare(
                  b.client + "\u0000" + b.name + "\u0000" + b.uriTemplate,
                ),
              )
            const content = JSON.stringify({ resourceTemplates: filtered.map(formatMcpResourceTemplate) }, null, 2)
            const truncated = yield* truncate.output(content, {}, input.agent)
            const output = {
              title: parsed.server ? `MCP resource templates: ${parsed.server}` : "MCP resource templates",
              metadata: {
                count: filtered.length,
                servers: resourceServers,
                ...(parsed.server ? { server: parsed.server } : {}),
                truncated: truncated.truncated,
                ...(truncated.truncated && { outputPath: truncated.outputPath }),
              },
              output: truncated.content,
            }
            yield* plugin.trigger(
              "tool.execute.after",
              {
                tool: MCP_RESOURCE_TOOLS.listTemplates,
                sessionID: ctx.sessionID,
                callID: opts.toolCallId,
                args,
                ...routeContext,
              },
              output,
            )
            if (opts.abortSignal?.aborted) {
              yield* input.processor.completeToolCall(opts.toolCallId, output)
            }
            return output
          }),
        )
      },
    })

    tools[MCP_RESOURCE_TOOLS.read] = tool({
      description:
        "Read a specific resource from an MCP server using the server name and resource URI. The URI is an MCP identifier and does not need to be a file URL.",
      inputSchema: jsonSchema(
        ProviderTransform.schema(input.model, {
          type: "object",
          properties: {
            server: {
              type: "string",
              description: "MCP server name exactly as returned by list_mcp_resources.",
            },
            uri: {
              type: "string",
              description: "Resource URI to read. Use the exact URI string returned by list_mcp_resources.",
            },
          },
          required: ["server", "uri"],
          additionalProperties: false,
        }),
      ),
      execute(args, opts) {
        return guard(args, opts, { tool: MCP_RESOURCE_TOOLS.read, lookup: true }, (call) =>
          Effect.gen(function* () {
            const parsed = parseReadMcpResourceArgs(args)
            const ctx = context(toRecord(args), opts, call)
            const clients = yield* mcp.clients()
            const client = clients[parsed.server]
            if (!client) {
              throw new Error(`MCP server "${parsed.server}" is not connected`)
            }
            if (!client.getServerCapabilities()?.resources) {
              throw new Error(`MCP server "${parsed.server}" does not support resources`)
            }
            yield* plugin.trigger(
              "tool.execute.before",
              { tool: MCP_RESOURCE_TOOLS.read, sessionID: ctx.sessionID, callID: opts.toolCallId, ...routeContext },
              { args },
            )
            yield* ctx.ask({
              permission: "read",
              metadata: { server: parsed.server, uri: parsed.uri },
              patterns: [`mcp:${parsed.server}:${parsed.uri}`],
              always: [`mcp:${parsed.server}:*`],
            })

            const content = yield* mcp.readResource(parsed.server, parsed.uri)
            if (!content) throw new Error(`Failed to read MCP resource: ${parsed.server}/${parsed.uri}`)

            const formatted = formatMcpResourceContent(parsed.server, parsed.uri, content)
            const truncated = yield* truncate.output(formatted.text, {}, input.agent)
            const output = {
              title: `MCP resource: ${parsed.uri}`,
              metadata: {
                server: parsed.server,
                uri: parsed.uri,
                contents: formatted.contents,
                attachments: formatted.attachments.length,
                truncated: truncated.truncated,
                ...(truncated.truncated && { outputPath: truncated.outputPath }),
              },
              output: truncated.content,
              attachments: formatted.attachments.map((attachment) => ({
                ...attachment,
                id: PartID.ascending(),
                sessionID: ctx.sessionID,
                messageID: input.processor.message.id,
              })),
            }
            yield* plugin.trigger(
              "tool.execute.after",
              {
                tool: MCP_RESOURCE_TOOLS.read,
                sessionID: ctx.sessionID,
                callID: opts.toolCallId,
                args,
                ...routeContext,
              },
              output,
            )
            if (opts.abortSignal?.aborted) {
              yield* input.processor.completeToolCall(opts.toolCallId, output)
            }
            return output
          }),
        )
      },
    })
  }

  for (const id of Object.values(MCP_RESOURCE_TOOLS)) {
    if (!exposed(id)) delete tools[id]
  }
  if (flags.experimentalCodeMode) return tools

  for (const [key, entry] of Object.entries(yield* mcp.tools())) {
    if (!exposed(key)) continue
    const item = McpCatalog.convertTool(entry.def, entry.client, entry.timeout)
    const execute = item.execute
    if (!execute) continue

    const schema = yield* Effect.promise(() => Promise.resolve(asSchema(item.inputSchema).jsonSchema))
    const transformed = ProviderTransform.schema(input.model, { ...schema, properties: schema.properties ?? {} })
    item.inputSchema = jsonSchema(transformed)
    const limit = {
      tool: key,
      lookup: entry.def.annotations?.readOnlyHint === true,
      declared:
        entry.toolTimeout === undefined
          ? undefined
          : { ms: entry.toolTimeout, source: `config: mcp.${entry.server}.tool_timeout` },
    }
    item.execute = (args, opts) =>
      guard(args, opts, limit, (call) =>
        Effect.gen(function* () {
          const ctx = context(args, opts, call)
          yield* plugin.trigger(
            "tool.execute.before",
            { tool: key, sessionID: ctx.sessionID, callID: opts.toolCallId, ...routeContext },
            { args },
          )
          const result: Awaited<ReturnType<NonNullable<typeof execute>>> = yield* Effect.gen(function* () {
            yield* ctx.ask({ permission: key, metadata: {}, patterns: ["*"], always: ["*"] })
            return yield* OwnerQuiescence.toolCall(
              () => execute(args, { ...opts, abortSignal: call.signal }),
              `tool ${key} call ${opts.toolCallId}`,
            )
          }).pipe(
            Effect.withSpan("Tool.execute", {
              attributes: {
                "tool.name": key,
                "tool.call_id": opts.toolCallId,
                "session.id": ctx.sessionID,
                "message.id": input.processor.message.id,
              },
            }),
          )
          yield* plugin.trigger(
            "tool.execute.after",
            { tool: key, sessionID: ctx.sessionID, callID: opts.toolCallId, args, ...routeContext },
            result,
          )

          const textParts: string[] = []
          const attachments: Omit<SessionV1.FilePart, "id" | "sessionID" | "messageID">[] = []
          for (const contentItem of result.content) {
            if (contentItem.type === "text") textParts.push(contentItem.text)
            else if (contentItem.type === "image") {
              attachments.push({
                type: "file",
                mime: contentItem.mimeType,
                url: `data:${contentItem.mimeType};base64,${contentItem.data}`,
              })
            } else if (contentItem.type === "resource") {
              const { resource } = contentItem
              if (resource.text) textParts.push(resource.text)
              if (resource.blob) {
                const mime = resource.mimeType ?? "application/octet-stream"
                const size = base64Size(resource.blob)
                if (!SUPPORTED_MCP_RESOURCE_ATTACHMENT_MIMES.has(mime)) {
                  textParts.push(
                    `[Binary MCP resource omitted: ${resource.uri} (${mime}, ${formatBytes(size)}) is not a supported attachment type]`,
                  )
                  continue
                }
                if (size > MAX_MCP_RESOURCE_BLOB_BYTES) {
                  textParts.push(
                    `[Binary MCP resource omitted: ${resource.uri} (${mime}, ${formatBytes(size)}) exceeds ${formatBytes(MAX_MCP_RESOURCE_BLOB_BYTES)}]`,
                  )
                  continue
                }
                attachments.push({
                  type: "file",
                  mime,
                  url: `data:${mime};base64,${resource.blob}`,
                  filename: resource.uri,
                })
              }
            }
          }

          const truncated = yield* truncate.output(textParts.join("\n\n"), {}, input.agent)
          const metadata = {
            ...result.metadata,
            truncated: truncated.truncated,
            ...(truncated.truncated && { outputPath: truncated.outputPath }),
          }

          const output = {
            title: "",
            metadata,
            output: truncated.content,
            attachments: attachments.map((attachment) => ({
              ...attachment,
              id: PartID.ascending(),
              sessionID: ctx.sessionID,
              messageID: input.processor.message.id,
            })),
            content: result.content,
          }
          if (opts.abortSignal?.aborted) {
            yield* input.processor.completeToolCall(opts.toolCallId, output)
          }
          return output
        }),
      )
    tools[key] = item
  }

  const deferred: string[] = []
  for (const [id, item] of Object.entries(tools)) {
    const output = { deferred: false }
    yield* plugin.trigger(
      "tool.deferral",
      { toolID: id, providerID: input.model.providerID, modelID: input.model.api.id, npm: input.model.api.npm },
      output,
    )
    if (!output.deferred) continue
    item.providerOptions = deferLoading(item.providerOptions)
    deferred.push(id)
  }
  if (deferred.length > 0 && input.model.api.npm === "@ai-sdk/openai" && !(OPENAI_TOOL_SEARCH in tools)) {
    // `openai.tools.toolSearch()` in `ai`'s own shape: @ai-sdk/openai carries a
    // second provider-utils, so its tool objects do not type as `ai`'s.
    tools[OPENAI_TOOL_SEARCH] = {
      type: "provider",
      id: "openai.tool_search",
      args: {},
      inputSchema: jsonSchema({ type: "object", properties: {} }),
    } satisfies AITool
  }

  return tools
})

/** The Responses API's hosted tool search, which loads the deferred tools the model asks for. */
export const OPENAI_TOOL_SEARCH = "tool_search"

/** Mark a tool `defer_loading` for both providers that read it; each ignores the other's key. */
export function deferLoading(options: AITool["providerOptions"]): NonNullable<AITool["providerOptions"]> {
  return {
    ...options,
    anthropic: { ...options?.["anthropic"], deferLoading: true },
    openai: { ...options?.["openai"], deferLoading: true },
  }
}

function toRecord(value: unknown) {
  if (isRecord(value)) return value
  return {}
}

function parseListMcpResourcesArgs(value: unknown) {
  const args = toRecord(value)
  return { server: optionalString(args, "server") }
}

function parseReadMcpResourceArgs(value: unknown) {
  const args = toRecord(value)
  return { server: requiredString(args, "server"), uri: requiredString(args, "uri") }
}

function optionalString(args: Record<string, unknown>, key: string) {
  const value = args[key]
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string") throw new Error(`${key} must be a string`)
  return value
}

function requiredString(args: Record<string, unknown>, key: string) {
  const value = optionalString(args, key)
  if (value) return value
  throw new Error(`${key} is required`)
}

function formatMcpResource(resource: MCP.Resource) {
  const result = Object.fromEntries(Object.entries(resource).filter((entry) => entry[0] !== "client"))
  return { ...result, server: resource.client }
}

function formatMcpResourceTemplate(template: Record<string, unknown> & { client: string }) {
  const result = Object.fromEntries(Object.entries(template).filter((entry) => entry[0] !== "client"))
  return { ...result, server: template.client }
}

function formatMcpResourceContent(server: string, uri: string, content: { contents: unknown }) {
  const items = (Array.isArray(content.contents) ? content.contents : [content.contents]).filter(isRecord)
  const text: string[] = []
  const attachments: Omit<SessionV1.FilePart, "id" | "sessionID" | "messageID">[] = []

  for (const item of items) {
    const itemUri = typeof item.uri === "string" ? item.uri : uri
    const mime = typeof item.mimeType === "string" ? item.mimeType : "application/octet-stream"
    if (typeof item.text === "string") {
      text.push(`Resource: ${itemUri}\nMIME: ${mime}\n${item.text}`)
      continue
    }
    if (typeof item.blob === "string") {
      const size = base64Size(item.blob)
      if (!SUPPORTED_MCP_RESOURCE_ATTACHMENT_MIMES.has(mime)) {
        text.push(
          `[Binary MCP resource omitted: ${itemUri} (${mime}, ${formatBytes(size)}) is not a supported attachment type]`,
        )
        continue
      }
      if (size > MAX_MCP_RESOURCE_BLOB_BYTES) {
        text.push(
          `[Binary MCP resource omitted: ${itemUri} (${mime}, ${formatBytes(size)}) exceeds ${formatBytes(MAX_MCP_RESOURCE_BLOB_BYTES)}]`,
        )
        continue
      }
      text.push(`[Binary MCP resource attached: ${itemUri} (${mime})]`)
      attachments.push({
        type: "file",
        mime,
        url: `data:${mime};base64,${item.blob}`,
        filename: itemUri,
      })
      continue
    }
    text.push(`[MCP resource content without text or blob: ${itemUri}]`)
  }

  return {
    contents: items.length,
    attachments,
    text: text.join("\n\n") || `MCP resource ${uri} from ${server} returned no contents.`,
  }
}

function base64Size(value: string) {
  const trimmed = value.replace(/\s/g, "")
  const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding)
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${Math.ceil(value / 1024)} KB`
  return `${Math.ceil(value / (1024 * 1024))} MB`
}

export * as SessionTools from "./tools"
