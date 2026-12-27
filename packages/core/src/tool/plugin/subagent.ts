export * as SubagentTool from "./subagent.js"

import { ToolFailure } from "@opencode/ai/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { Cause, Effect, Exit, Predicate, Schema } from "effect"
import { Agent } from "../../agent.js"
import { Config } from "../../config.js"
import { Database } from "../../database/database.js"
import { EngineStop } from "../../engine-stop.js"
import { Job } from "../../job.js"
import { Model } from "../../model.js"
import { Permission } from "../../permission.js"
import { Session } from "../../session.js"
import { SessionSchema } from "../../session/schema.js"
import { SubagentDepth } from "../../session/subagent-depth.js"
import { SubagentCompletion } from "../../session/subagent-completion.js"
import { SubagentGroup } from "../../session/subagent-group.js"
import { SubagentJob } from "../../session/subagent-job.js"
import { Flag } from "../../flag.js"
import { waitOffered } from "../wait-guidance.js"

export const name = "subagent"

export const backgroundResult = (
  sessionID: SessionSchema.ID,
  wait: boolean,
  join = false,
  notice?: SubagentGroup.Notice,
) => ({
  sessionID,
  status: "running" as const,
  output: [
    notice === "none"
      ? `The subagent is working in the background (sessionID: ${sessionID}). No completion notice was requested.`
      : typeof notice === "object"
        ? `The subagent is working in the background (sessionID: ${sessionID}). One notice is delivered when all slots of group ${notice.group.id} settle.`
        : join
          ? `The subagent is working in the background (sessionID: ${sessionID}). You will receive a <background-result kind="subagent"> message when it goes idle.`
          : `The subagent is working in the background (sessionID: ${sessionID}). You will receive a <background-result kind="subagent"> message when it goes idle, and again after each later round of work.`,
    "DO NOT sleep, poll, proactively check on its progress, or duplicate this subagent's work.",
    wait
      ? "Keep working on other tasks, or call `wait` when you have nothing else to do."
      : "Work on non-overlapping tasks, or briefly tell the user what you launched and end your response.",
    "To send it follow-ups or change its instructions while it runs, call subagent again with this sessionID.",
  ].join("\n"),
})

export const Input = Schema.Struct({
  agent: Schema.String.annotate({
    description:
      "The type of specialized agent to use for this task. If the user asks for a subagent by a name that is not one of the available subagents, they most likely mean a model: pick a suitable agent and pass the name through the model parameter instead.",
  }),
  description: Schema.String.annotate({ description: "A short 3-5 word label for the task, displayed to the user" }),
  prompt: Schema.String.annotate({ description: "The task for the subagent to perform" }),
  model: Schema.optionalKey(Schema.String).annotate({
    description:
      'NEVER set this unless the user explicitly asks for a particular model or variant. It must be a chat model; image and decision models can\'t run subagents. The value is written as "providerID/modelID", or "providerID/modelID#variant" to include a variant. Do not guess the ID: look the model up with the models tool, filtering to your own provider first.',
  }),
  sessionID: Schema.optionalKey(SessionSchema.ID).annotate({
    description: "Send a follow-up to an existing subagent, running or finished. Omit to start a new one.",
  }),
  fork: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Start a new child from the current session's settled context. Omit sessionID when forking.",
  }),
  notice: Schema.optionalKey(SubagentGroup.Notice).annotate({
    description:
      'Completion delivery: "each" (default), "none", or {group: {id, index, total}} for one fixed-group notice.',
  }),
})

export const Output = Schema.Struct({
  sessionID: SessionSchema.ID,
  status: Schema.Literal("running"),
  output: Schema.String,
})
export const description = (wait: boolean, join = false) =>
  [
    "Spawns an agent in a child session to work on the specified task.",
    join
      ? 'Subagents always run in the background: the call returns immediately with a sessionID, and you receive a `<background-result kind="subagent">` message when the child goes idle.'
      : 'Subagents always run in the background: the call returns immediately with a sessionID, and you receive a `<background-result kind="subagent">` message each time the child goes idle, including after later work.',
    wait
      ? "Keep working on non-overlapping tasks, or call `wait` when you have nothing else to do. Do not sleep, poll, or proactively check on the child's progress."
      : "Keep working on non-overlapping tasks, or briefly tell the user what you launched and end your response. Do not sleep, poll, or proactively check on the child's progress.",
    "New child sessions start with fresh context unless fork is true. Include all relevant context and instructions for a fresh child.",
    "Pass the returned sessionID to continue that specific child conversation. A follow-up to a running child joins its current run.",
  ].join("\n")

export const Plugin = {
  id: "opencode.tool.subagent",
  effect: Effect.fn("SubagentTool.Plugin")(function* (ctx: Context) {
    const sessions = yield* Session.Service
    const jobs = yield* Job.Service
    const agents = yield* Agent.Service
    const config = yield* Config.Service
    const flags = yield* Flag.Service
    const permission = yield* Permission.Service
    const models = yield* Model.Service
    const subagents = yield* SubagentJob.Service
    const claims = yield* EngineStop.Service
    const db = (yield* Database.Service).db

    const resolveModel = (input: string) => resolveModelRef(models, input)

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: { codemode: false },
          description: description(waitOffered(flags), flags.current().subagent_join.enabled),
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                const group =
                  typeof input.notice === "object"
                    ? yield* SubagentGroup.register(db, {
                        parentSessionID: context.sessionID,
                        group: input.notice.group,
                        description: input.description,
                        agent: input.agent,
                      }).pipe(Effect.mapError((error) => new ToolFailure({ message: error.message })))
                    : undefined
                let launched = false
                return yield* restore(
                  Effect.gen(function* () {
                    if (input.fork && input.sessionID !== undefined)
                      return yield* new ToolFailure({ message: "fork can only start a new subagent; omit sessionID" })
                    const parent = yield* sessions
                      .get(context.sessionID)
                      .pipe(
                        Effect.mapError(
                          (error) =>
                            new ToolFailure({ message: `Parent session not found: ${context.sessionID}`, error }),
                        ),
                      )
                    const limit = yield* SubagentDepth.reached(parent, sessions, config).pipe(
                      Effect.mapError(
                        (error) => new ToolFailure({ message: `Parent session not found: ${error.sessionID}`, error }),
                      ),
                    )
                    if (limit !== undefined)
                      return yield* new ToolFailure({
                        message: `Subagent depth limit reached (${limit}). Increase "experimental.subagent_depth" to allow nested subagents.`,
                      })
                    const agent = yield* agents.resolve(input.agent)
                    if (agent === undefined) return yield* new ToolFailure({ message: `Unknown agent: ${input.agent}` })
                    const existing =
                      input.sessionID === undefined
                        ? undefined
                        : yield* sessions
                            .get(input.sessionID)
                            .pipe(
                              Effect.mapError(
                                (error) =>
                                  new ToolFailure({ message: `Subagent session not found: ${input.sessionID}`, error }),
                              ),
                            )
                    if (existing !== undefined && existing.parentID !== context.sessionID)
                      return yield* new ToolFailure({
                        message: `Session ${existing.id} is not a child of the current session`,
                      })
                    const forked = input.fork === true || existing?.fork?.sessionID === context.sessionID
                    if (agent.mode === "primary" && !(forked && agent.id === (yield* agents.select(parent.agent)).id))
                      return yield* new ToolFailure({ message: `Agent ${input.agent} cannot run as a subagent` })
                    yield* permission
                      .assert({
                        action: name,
                        resources: [agent.id],
                        save: [agent.id],
                        ...Permission.invocation(context),
                      })
                      .pipe(
                        Effect.mapError((error) => new ToolFailure({ message: `Subagent denied: ${agent.id}`, error })),
                      )
                    const override = input.model === undefined ? undefined : yield* resolveModel(input.model)
                    // A subagent is an independent conversation; don't implicitly inherit persistent reasoning.
                    const inherited =
                      parent.model?.providerID === "openai" && parent.model.variant === "persistent"
                        ? Model.Ref.make({ id: parent.model.id, providerID: parent.model.providerID })
                        : parent.model
                    const model = override ?? agent.model ?? inherited
                    const child =
                      existing ??
                      (input.fork
                        ? yield* sessions
                            .fork({
                              sessionID: parent.id,
                              child: { title: input.description, agent: agent.id, model },
                            })
                            .pipe(Effect.mapError((error) => new ToolFailure({ message: error.message, error })))
                        : yield* sessions
                            .create({ parentID: parent.id, title: input.description, agent: agent.id, model })
                            .pipe(
                              Effect.mapError(
                                (error) =>
                                  new ToolFailure({
                                    message:
                                      error._tag === "Session.FolderNotFoundError" ||
                                      error._tag === "EngineStop.RefusedError"
                                        ? error.message
                                        : `Parent session not found: ${parent.id}`,
                                    error,
                                  }),
                              ),
                            ))

                    const wasRunning =
                      existing !== undefined &&
                      ((yield* sessions.active).has(child.id) || (yield* jobs.get(child.id))?.status === "running")
                    if (group && wasRunning)
                      return yield* new ToolFailure({ message: "A group slot cannot join an already running subagent" })
                    if (group && existing)
                      yield* SubagentGroup.claimChild(db, group, child.id).pipe(
                        Effect.mapError((error) => new ToolFailure({ message: error.message })),
                      )
                    if (!group && !wasRunning && (yield* SubagentGroup.owners(db, child.id)).length > 0)
                      return yield* new ToolFailure({ message: "A group slot is preparing this subagent" })
                    yield* subagents.admit(
                      child.id,
                      Effect.gen(function* () {
                        const running =
                          existing !== undefined &&
                          ((yield* sessions.active).has(child.id) || (yield* jobs.get(child.id))?.status === "running")
                        if (group && running)
                          return yield* new ToolFailure({
                            message: "A group slot cannot join an already running subagent",
                          })
                        if (!group && !wasRunning && (yield* SubagentGroup.owners(db, child.id)).length > 0)
                          return yield* new ToolFailure({ message: "A group slot is preparing this subagent" })
                        // Continuing with a different agent switches the child, mirroring create semantics
                        // where an explicit model wins over the agent's configured model, which wins over the inherited one.
                        if (existing !== undefined) {
                          const switched = existing.agent !== agent.id
                          const model = override ?? (switched ? agent.model : undefined)
                          yield* Effect.all([
                            switched ? sessions.switchAgent({ sessionID: existing.id, agent: agent.id }) : Effect.void,
                            model === undefined ? Effect.void : sessions.switchModel({ sessionID: existing.id, model }),
                          ]).pipe(
                            Effect.mapError(
                              (error) =>
                                new ToolFailure({
                                  message: `Failed to switch subagent session: ${existing.id}`,
                                  error,
                                }),
                            ),
                          )
                        }

                        if (group && !existing)
                          yield* SubagentGroup.update(db, group, { status: "running", childSessionID: child.id })
                        // A child that is not draining yet must be admitted without waking: the job's resume
                        // owns the start, so the period cannot run before its boundary is registered.
                        yield* context.progress({ sessionID: child.id, status: "running" })
                        yield* Effect.gen(function* () {
                          if (!running)
                            yield* sessions
                              .setMetadata({
                                sessionID: child.id,
                                mode: "merge",
                                metadata: { subagentNotice: input.notice === "none" || group ? "none" : "each" },
                              })
                              .pipe(Effect.mapError((error) => new ToolFailure({ message: error.message, error })))
                          const promptID = yield* sessions
                            .prompt({
                              sessionID: child.id,
                              text:
                                existing === undefined
                                  ? ["You are a subagent spawned by another session.", input.prompt].join("\n")
                                  : input.prompt,
                              ...(running ? {} : { resume: false }),
                            })
                            .pipe(
                              Effect.mapError(
                                (error) =>
                                  new ToolFailure({ message: `Failed to prompt subagent: ${child.id}`, error }),
                              ),
                            )

                          const recovery = {
                            kind: "subagent" as const,
                            parentSessionID: context.sessionID,
                            childSessionID: child.id,
                            agent: agent.name,
                            description: input.description,
                            ...(input.notice ? { notice: input.notice } : {}),
                            ...(group ? { group } : {}),
                            ...(forked ? { after: promptID.id } : {}),
                          }
                          yield* subagents.start(recovery)
                          launched = true
                        }).pipe(Effect.uninterruptible)
                      }),
                    )
                    return backgroundResult(
                      child.id,
                      waitOffered(flags),
                      flags.current().subagent_join.enabled,
                      input.notice,
                    )
                  }),
                ).pipe(
                  Effect.onExit((exit) => {
                    if (!group || launched || Exit.isSuccess(exit)) return Effect.void
                    return Effect.gen(function* () {
                      yield* SubagentGroup.update(db, group, {
                        status: Cause.hasInterruptsOnly(exit.cause) ? "cancelled" : "error",
                        error: Cause.pretty(exit.cause),
                      })
                      const state = yield* SubagentGroup.get(db, group.parentSessionID, group.id)
                      if (state)
                        yield* SubagentCompletion.deliverGroup(sessions, { db, state }).pipe(
                          Effect.provideService(EngineStop.Service, claims),
                          Effect.catchTag("EngineStop.RefusedError", () => Effect.void),
                          Effect.orDie,
                        )
                    })
                  }),
                )
              }),
            ).pipe(
              claims.within,
              Effect.catchTag("EngineStop.RefusedError", (error) =>
                Effect.fail(new ToolFailure({ message: error.message })),
              ),
              Effect.map((output) => ({
                output,
                content: output.output,
                metadata: { sessionID: output.sessionID, status: output.status },
              })),
            ),
        }),
      )
      .pipe(Effect.orDie)

    yield* ctx.tool.hook("execute.before", (event) =>
      Effect.sync(() => {
        if (event.tool !== name || !Predicate.isObject(event.input)) return
        if (event.input.model !== "" && event.input.sessionID !== "") return
        const input = { ...event.input }
        if (input.model === "") delete input.model
        if (input.sessionID === "") delete input.sessionID
        event.input = input
      }),
    )

    const hook = (event: SessionHooks["context"]) =>
      Effect.gen(function* () {
        const tool = event.tools[name]
        if (!tool) return
        const selected = yield* agents.resolve(event.agent)
        if (!selected) return
        const available = (yield* agents.list())
          .filter(
            (agent) =>
              agent.mode !== "primary" &&
              !agent.hidden &&
              Permission.evaluate(name, agent.id, selected.permissions).effect !== "deny",
          )
          .toSorted((a, b) => a.id.localeCompare(b.id))
        if (available.length === 0) return
        tool.description = [
          tool.description,
          "",
          "Available subagents:",
          ...available.map(
            (agent) =>
              `- ${agent.id}: ${agent.description ?? "This subagent should only be called when explicitly requested."}`,
          ),
        ].join("\n")
      })
    yield* ctx.session.hook("context", hook)
    yield* ctx.session.hook("compaction", hook)
    yield* ctx.session.hook("generate", hook)
  }),
}

/** A model a caller named as "providerID/modelID" or "providerID/modelID#variant", checked to be an available chat model. */
export const resolveModelRef = Effect.fn("SubagentTool.resolveModel")(function* (
  models: Model.Interface,
  input: string,
) {
  const isDefault = input.indexOf("#") === input.length - "#default".length && input.endsWith("#default")
  const ref = yield* Model.resolveRef(models, isDefault ? input.slice(0, -"#default".length) : input).pipe(
    Effect.mapError((error) => new ToolFailure({ message: error.reason })),
  )
  return isDefault ? Model.Ref.make({ ...ref, variant: Model.VariantID.make("default") }) : ref
})
