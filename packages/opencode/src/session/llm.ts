import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Busy } from "@/busy"
import { llmClient } from "@opencode-ai/core/effect/app-node-platform"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Provider } from "@/provider/provider"
import { MeridianRouting } from "@/provider/meridian-routing"
import { MeridianAttribution } from "@/provider/meridian-attribution"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import { Context, Effect, Layer, Schema } from "effect"
import * as Stream from "effect/Stream"
import { streamText, wrapLanguageModel, type ModelMessage, type Tool } from "ai"
import type { LLMEvent } from "@opencode-ai/llm"
import type { AutoSwitchContext } from "@opencode-ai/plugin"
import { AutoSwitch } from "./auto-switch"
import { LLMClient } from "@opencode-ai/llm/route"
import type { LLMClientService } from "@opencode-ai/llm/route"
import { GitLabWorkflowLanguageModel } from "gitlab-ai-provider"
import { ProviderTransform } from "@/provider/transform"
import { Config } from "@/config/config"
import type { Agent } from "@/agent/agent"
import { Plugin } from "@/plugin"
import { Permission } from "@/permission"
import { EventV2Bridge } from "@/event-v2-bridge"
import { EventV2 } from "@opencode-ai/core/event"
import { Wildcard } from "@/util/wildcard"
import { SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { CybersecPreservation } from "@/session/cybersec-preservation"
import { Auth } from "@/auth"
import { EffectBridge } from "@/effect/bridge"
import { RuntimeFlags } from "@/effect/runtime-flags"
import * as Option from "effect/Option"
import * as OtelTracer from "@effect/opentelemetry/Tracer"
import { LLMAISDK } from "./llm/ai-sdk"
import { LLMNativeRuntime } from "./llm/native-runtime"
import { LLMRequestPrep } from "./llm/request"
import { AutoSwitchTranscript } from "./auto-switch-transcript"
import { replayHostedToolSearch } from "./llm/hosted-tool-search"

export const OUTPUT_TOKEN_MAX = ProviderTransform.OUTPUT_TOKEN_MAX
const isSessionID = Schema.is(SessionID)

export type PreparedRequest = {
  readonly model: Provider.Model
  readonly messages: readonly ModelMessage[]
  readonly system: readonly string[]
  readonly tools: Readonly<Record<string, Tool>>
  readonly maxOutputTokens: number | undefined
  readonly options: Readonly<Record<string, unknown>>
}

export type StreamInput = {
  onDispatch?: (longRunningHostedWorkPossible: boolean) => void
  user: SessionV1.User
  sessionID: string
  parentSessionID?: string
  model: Provider.Model
  agent: Agent.Info
  permission?: PermissionV1.Ruleset
  system: string[]
  messages: ModelMessage[]
  readonly requestTail?: string
  small?: boolean
  tools: Record<string, Tool>
  retries?: number
  toolChoice?: "auto" | "required" | "none"
  readonly meridianPurpose?: MeridianAttribution.Purpose
  readonly promptOrigin?: SessionV1.PromptOrigin
  readonly validateRequest?: (request: PreparedRequest) => Effect.Effect<boolean>
  readonly beforeDispatch?: () => Effect.Effect<boolean>
  readonly preferredReturn?: true
  /** Have Meridian replay the whole history instead of going on from its own copy of the session. */
  readonly replayHistory?: boolean
  /** Leave thinking with a fixed budget out of this request. Adaptive thinking stays. */
  readonly withoutManualThinking?: boolean
  readonly autoSwitch?: AutoSwitchContext
  /** Sent as `x-request-id` when the request goes to Meridian, so the caller can match Meridian's answer to it. */
  readonly requestID?: string
}

export type StreamRequest = StreamInput & {
  abort: AbortSignal
}

export interface Interface {
  readonly stream: (input: StreamInput) => Stream.Stream<LLMEvent, unknown>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/LLM") {}

export const use = serviceUse(Service)

const live: Layer.Layer<
  Service,
  never,
  | Auth.Service
  | Config.Service
  | Provider.Service
  | Plugin.Service
  | Permission.Service
  | EventV2Bridge.Service
  | LLMClientService
  | RuntimeFlags.Service
  | Session.Service
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const auth = yield* Auth.Service
    const config = yield* Config.Service
    const provider = yield* Provider.Service
    const plugin = yield* Plugin.Service
    const perm = yield* Permission.Service
    const events = yield* EventV2Bridge.Service
    const llmClient = yield* LLMClient.Service
    const flags = yield* RuntimeFlags.Service
    const sessions = yield* Session.Service

    const run = Effect.fn("LLM.run")(function* (input: StreamRequest) {
      yield* Effect.logInfo("stream", {
        providerID: input.model.providerID,
        modelID: input.model.id,
        "session.id": input.sessionID,
        small: (input.small ?? false).toString(),
        agent: input.agent.name,
        mode: input.agent.mode,
      })

      const beforeDispatch = input.beforeDispatch
      const validateRequest = input.validateRequest
      if (input.preferredReturn && !beforeDispatch) {
        return yield* Effect.fail(new MeridianRouting.DispatchBlocked())
      }
      const trust = yield* MeridianRouting.resolvedTrust()
      const routeProvider = MeridianRouting.routeProvider(input.model.providerID)
      const target = beforeDispatch && routeProvider && MeridianRouting.requestEffort({
        provider: routeProvider,
        model: input.model,
        variant: input.user.model.variant ?? null,
      })
      const item = yield* provider.getProvider(input.model.providerID)
      const source = beforeDispatch ? undefined : MeridianRouting.transportFor(trust, input.model, undefined, item.options.baseURL)
      const attribution = input.meridianPurpose
        ? MeridianAttribution.request(
            { purpose: input.meridianPurpose, sessionID: input.sessionID, version: InstallationVersion },
            input.promptOrigin,
          )
        : undefined
      // Both adapters can check transport eligibility before reading the same session snapshot.
      const sessionID = input.sessionID
      const cybersecPreservation =
        input.model.providerID === "anthropic" && input.model.api.npm === "@ai-sdk/anthropic" && isSessionID(sessionID)
          ? yield* Effect.cached(
              Effect.suspend(() => sessions.get(sessionID)).pipe(
                Effect.map((session) => CybersecPreservation.stored(session).preference),
                Effect.catchTag("NotFoundError", () => Effect.succeed("inherit" as const)),
              ),
            )
          : undefined
      const [standardLanguage, cfg, info] = yield* Effect.all(
        [
          beforeDispatch
            ? Effect.void
            : provider.getLanguage(input.model, { transport: source, attribution, cybersecPreservation, onDispatch: input.onDispatch }),
          config.get(),
          auth.get(input.model.providerID),
        ],
        { concurrency: "unbounded" },
      ).pipe(Busy.track("llm.language"))

      const isWorkflow = standardLanguage instanceof GitLabWorkflowLanguageModel
      const prepared = yield* LLMRequestPrep.prepare({
        ...input,
        provider: item,
        auth: info,
        plugin,
        flags,
        isWorkflow,
        autoSwitch: input.autoSwitch,
      }).pipe(Busy.track("llm.prepare", { detail: `${input.messages.length} messages` }))

      const budget = {
        model: input.model,
        system: prepared.system,
        tools: prepared.tools,
        maxOutputTokens: prepared.params.maxOutputTokens,
        options: prepared.params.options,
      }
      const requestTail = input.requestTail
      const tail = requestTail
        ? yield* Effect.promise(() => AutoSwitchTranscript.keepRequestTail({ ...budget, messages: prepared.messages }, requestTail))
        : undefined
      const messages: ModelMessage[] = tail ? [...prepared.messages, { role: "user", content: tail }] : prepared.messages

      // Wire up toolExecutor for DWS workflow models so that tool calls
      // from the workflow service are executed via opencode's tool system
      // and results sent back over the WebSocket.
      const bridge = yield* EffectBridge.make()
      const validate = () => validateRequest?.({
        ...budget,
        messages,
      }) ?? Effect.succeed(true)
      const fenced = (() => {
        if (!beforeDispatch || !target) return undefined
        const fence = {
          effort: target.effort,
          singleDispatch: input.retries === 0,
          dispatch: (send: () => Promise<Response>) => bridge.promise(Effect.gen(function* () {
            if (!(yield* validate())) return yield* Effect.fail(new MeridianRouting.DispatchBlocked())
            const started = yield* AutoSwitch.withOwnerDispatch(SessionID.make(input.sessionID))(Effect.gen(function* () {
              if (!(yield* beforeDispatch())) return yield* Effect.fail(new MeridianRouting.DispatchBlocked())
              return yield* Effect.try({ try: () => ({ result: send() }), catch: (error) => error })
            }))
            return yield* Effect.tryPromise({ try: () => started.result, catch: (error) => error })
          })),
        }
        return MeridianRouting.transportFor(trust, input.model, fence, item.options.baseURL)
      })()
      const language = fenced
        ? yield* provider.getLanguage(input.model, { transport: fenced, attribution, cybersecPreservation, onDispatch: input.onDispatch })
        : standardLanguage
      if (!language || (beforeDispatch && !fenced) || (!fenced && validateRequest && !(yield* validate()))) {
        return yield* Effect.fail(new MeridianRouting.DispatchBlocked())
      }
      const base = item.options.baseURL ?? input.model.api.url
      const meridian = source || fenced || MeridianAttribution.matchesBase(base, input.model.api.npm) ||
        MeridianAttribution.matchesPreservationBase(base, input.model.api.npm)
      const named = Object.keys(prepared.headers).some((key) => key.toLowerCase() === "x-request-id")
      const headers = meridian
        ? {
            ...prepared.headers,
            ...(!named && { "x-request-id": input.requestID ?? crypto.randomUUID() }),
            ...(input.replayHistory && { "x-meridian-system-prompt-reset": "1" }),
          }
        : prepared.headers
      if (language instanceof GitLabWorkflowLanguageModel) {
        const workflowModel = language as GitLabWorkflowLanguageModel & {
          sessionID?: string
          sessionPreapprovedTools?: string[]
          approvalHandler?: (approvalTools: { name: string; args: string }[]) => Promise<{ approved: boolean }>
        }
        workflowModel.sessionID = input.sessionID
        workflowModel.systemPrompt = prepared.system.join("\n")
        workflowModel.toolExecutor = async (toolName, argsJson, _requestID) => {
          const t = prepared.tools[toolName]
          if (!t || !t.execute) {
            return { result: "", error: `Unknown tool: ${toolName}` }
          }
          try {
            const result = await t.execute!(JSON.parse(argsJson), {
              toolCallId: _requestID,
              messages: input.messages,
              abortSignal: input.abort,
            })
            const output = typeof result === "string" ? result : (result?.output ?? JSON.stringify(result))
            return {
              result: output,
              metadata: typeof result === "object" ? result?.metadata : undefined,
              title: typeof result === "object" ? result?.title : undefined,
            }
          } catch (e: any) {
            return { result: "", error: e.message ?? String(e) }
          }
        }

        const ruleset = Permission.merge(input.agent.permission ?? [], input.permission ?? [])
        workflowModel.sessionPreapprovedTools = Object.keys(prepared.tools).filter((name) => {
          const match = ruleset.findLast((rule) => Wildcard.match(name, rule.permission))
          return !match || match.action !== "ask"
        })

        const approvedToolsForSession = new Set<string>()
        workflowModel.approvalHandler = bridge.bind(async (approvalTools) => {
          const uniqueNames = [...new Set(approvalTools.map((t: { name: string }) => t.name))] as string[]
          // Auto-approve tools that were already approved in this session
          // (prevents infinite approval loops for server-side MCP tools)
          if (uniqueNames.every((name) => approvedToolsForSession.has(name))) {
            return { approved: true }
          }

          const id = PermissionV1.ID.ascending()
          let unsub: EventV2.Unsubscribe | undefined
          try {
            unsub = await bridge.promise(
              events.listen((event) => {
                if (event.type !== Permission.Event.Replied.type) return Effect.void
                const data = event.data as EventV2.Data<typeof Permission.Event.Replied>
                if (data.requestID !== id) return Effect.void
                void data.reply
                return Effect.void
              }),
            )
            const toolPatterns = approvalTools.map((t: { name: string; args: string }) => {
              try {
                const parsed = JSON.parse(t.args) as Record<string, unknown>
                const title = (parsed?.title ?? parsed?.name ?? "") as string
                return title ? `${t.name}: ${title}` : t.name
              } catch {
                return t.name
              }
            })
            const uniquePatterns = [...new Set(toolPatterns)] as string[]
            await bridge.promise(
              perm.ask({
                id,
                sessionID: SessionID.make(input.sessionID),
                permission: "workflow_tool_approval",
                patterns: uniquePatterns,
                metadata: { tools: approvalTools },
                always: uniquePatterns,
                ruleset: [],
              }),
            )
            for (const name of uniqueNames) approvedToolsForSession.add(name)
            workflowModel.sessionPreapprovedTools = [...(workflowModel.sessionPreapprovedTools ?? []), ...uniqueNames]
            return { approved: true }
          } catch {
            return { approved: false }
          } finally {
            if (unsub) await bridge.promise(unsub)
          }
        })
      }

      const tracer = cfg.experimental?.openTelemetry
        ? Option.getOrUndefined(yield* Effect.serviceOption(OtelTracer.OtelTracer))
        : undefined
      const telemetryTracer = tracer
        ? new Proxy(tracer, {
            get(target, prop, receiver) {
              if (prop !== "startSpan") return Reflect.get(target, prop, receiver)
              return (...args: Parameters<typeof target.startSpan>) => {
                const span = target.startSpan(...args)
                span.setAttribute("session.id", input.sessionID)
                return span
              }
            },
          })
        : undefined

      // Runtime seam: native is an opt-in adapter over @opencode-ai/llm. It
      // either returns a ready LLMEvent stream or a concrete fallback reason.
      // It neither sends Claude's `speed` nor reports the answer's, so a fast request, by model or variant, stays on the AI SDK.
      if (flags.experimentalNativeLlm && !source && !fenced && prepared.params.options.speed !== "fast") {
        const native = LLMNativeRuntime.stream({
          model: input.model,
          provider: item,
          auth: info,
          llmClient,
          messages,
          tools: prepared.tools,
          toolChoice: input.toolChoice,
          onDispatch: input.onDispatch,
          temperature: prepared.params.temperature,
          topP: prepared.params.topP,
          topK: prepared.params.topK,
          maxOutputTokens: prepared.params.maxOutputTokens,
          providerOptions: prepared.params.options,
          attribution,
          cybersecPreservation,
          headers,
          abort: input.abort,
        })
        if (native.type === "supported") {
          yield* Effect.logInfo("llm runtime selected", {
            "llm.runtime": "native",
            "llm.provider": input.model.providerID,
            "llm.model": input.model.id,
          })
          return {
            type: "native" as const,
            stream: native.stream,
          }
        }
        yield* Effect.logInfo("llm runtime selected", {
          "llm.runtime": "ai-sdk",
          "llm.provider": input.model.providerID,
          "llm.model": input.model.id,
          "llm.native_unsupported_reason": native.reason,
        })
        yield* Effect.logInfo("native runtime unavailable; falling back to ai-sdk", {
          providerID: input.model.providerID,
          modelID: input.model.id,
          "session.id": input.sessionID,
          small: (input.small ?? false).toString(),
          agent: input.agent.name,
          mode: input.agent.mode,
          reason: native.reason,
        })
      }

      yield* Effect.logInfo("llm runtime selected", {
        "llm.runtime": "ai-sdk",
        "llm.provider": input.model.providerID,
        "llm.model": input.model.id,
      })
      // Default runtime path: AI SDK owns provider execution and tool dispatch;
      // LLMAISDK.toLLMEvents below normalizes fullStream parts for the processor.
      return {
        type: "ai-sdk" as const,
        result: streamText({
          onError(error) {
            if (error.error instanceof MeridianRouting.DispatchBlocked || error.error instanceof MeridianRouting.TierEmpty || MeridianRouting.refusalOf(error.error)) return
            bridge.fork(
              Effect.logError("stream error", {
                providerID: input.model.providerID,
                modelID: input.model.id,
                "session.id": input.sessionID,
                small: (input.small ?? false).toString(),
                agent: input.agent.name,
                mode: input.agent.mode,
                error,
              }),
            )
          },
          // Copilot returns the authoritative billed amount only in provider-specific response fields.
          includeRawChunks: input.model.providerID.includes("github-copilot"),
          async experimental_repairToolCall(failed) {
            const lower = failed.toolCall.toolName.toLowerCase()
            if (lower !== failed.toolCall.toolName && prepared.tools[lower]) {
              return {
                ...failed.toolCall,
                toolName: lower,
              }
            }
            return {
              ...failed.toolCall,
              input: JSON.stringify({
                tool: failed.toolCall.toolName,
                error: failed.error.message,
              }),
              toolName: "invalid",
            }
          },
          temperature: prepared.params.temperature,
          topP: prepared.params.topP,
          topK: prepared.params.topK,
          providerOptions: ProviderTransform.providerOptions(input.model, prepared.params.options),
          activeTools: prepared.activeTools,
          tools: untilStopped(prepared.tools, input.abort),
          toolChoice: input.toolChoice,
          maxOutputTokens: prepared.params.maxOutputTokens,
          abortSignal: input.abort,
          headers,
          maxRetries: input.retries ?? 0,
          messages,
          model: wrapLanguageModel({
            model: language,
            middleware: [
              {
                specificationVersion: "v3" as const,
                async transformParams(args) {
                  if (args.type === "stream") {
                    // @ts-expect-error
                    args.params.prompt = ProviderTransform.message(
                      args.params.prompt,
                      input.model,
                      prepared.messageTransformOptions,
                    )
                    if (input.model.api.npm === "@ai-sdk/openai") return replayHostedToolSearch(args.params, prepared.messages)
                  }
                  return args.params
                },
              },
            ],
          }),
          experimental_telemetry: {
            isEnabled: cfg.experimental?.openTelemetry,
            functionId: "session.llm",
            tracer: telemetryTracer,
            metadata: {
              userId: cfg.username ?? "unknown",
              sessionId: input.sessionID,
            },
          },
        }),
      }
    })

    const stream: Interface["stream"] = (input) =>
      Stream.scoped(
        Stream.unwrap(
          Effect.gen(function* () {
            const ctrl = yield* Effect.acquireRelease(
              Effect.sync(() => new AbortController()),
              (ctrl) => Effect.sync(() => ctrl.abort()),
            )

            const result = yield* run({ ...input, abort: ctrl.signal })

            if (result.type === "native") return result.stream

            // Adapter seam: both runtimes expose the same LLMEvent stream. Native
            // already returns one; AI SDK streams are converted here.
            const state = LLMAISDK.adapterState()
            return Stream.fromAsyncIterable(result.result.fullStream, (e) =>
              e instanceof Error ? e : new Error(String(e)),
            ).pipe(
              Stream.mapEffect((event) => LLMAISDK.toLLMEvents(state, event)),
              Stream.flatMap((events) => Stream.fromIterable(events)),
            )
          }),
        ),
      )

    return Service.of({ stream })
  }),
)

/**
 * The AI SDK takes no result once its step was stopped, and throws an error nobody can catch when a second call still
 * settles then. So such a call never settles for it.
 */
function untilStopped(tools: Record<string, Tool>, signal: AbortSignal): Record<string, Tool> {
  return Object.fromEntries(
    Object.entries(tools).map(([name, item]) => {
      const execute = item.execute
      if (!execute) return [name, item]
      const guarded: NonNullable<Tool["execute"]> = (args, options) =>
        new Promise((resolve, reject) => {
          Promise.resolve(execute(args, options)).then(
            (result) => signal.aborted || resolve(result),
            (error: unknown) => signal.aborted || reject(error),
          )
        })
      return [name, { ...item, execute: guarded }]
    }),
  )
}

export const hasToolCalls = LLMRequestPrep.hasToolCalls

export const node = LayerNode.make({
  service: Service,
  layer: live,
  deps: [
    Auth.node,
    Config.node,
    Provider.node,
    Plugin.node,
    Permission.node,
    EventV2Bridge.node,
    llmClient,
    RuntimeFlags.node,
    Session.node,
  ],
})

export * as LLM from "./llm"
