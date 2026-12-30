import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer, Context, Option, Schema } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { eq } from "drizzle-orm"
import { EventV2Bridge } from "@/event-v2-bridge"
import { OwnerQuiescence } from "@/owner/quiescence"
import { MessageHistoryState } from "@/session/message-history-state"
import { Snapshot } from "../snapshot"
import { recoverDays } from "../snapshot/removed"
import { keptReasons, type Step } from "../snapshot/revert"
import { TuiEvent } from "@/server/tui-event"
import { Storage } from "@/storage/storage"
import { Session } from "./session"
import { MessageV2 } from "./message-v2"
import { SessionID, MessageID, PartID } from "./schema"
import { SessionRunState } from "./run-state"
import { SessionSummary } from "./summary"
import { BackgroundJob } from "@/background/job"
import { ToolBackground } from "@/tool/background"
import { ToolTimeout } from "@/tool/timeout"
import { skippedSnapshot } from "./snapshot-gap"
import { InstanceState } from "@/effect/instance-state"
import { NamedError } from "@opencode-ai/core/util/error"
import path from "path"

export const RevertInput = Schema.Struct({
  sessionID: SessionID,
  messageID: MessageID,
  partID: Schema.optional(PartID),
  exact: Schema.optional(Schema.Boolean).annotate({
    description:
      "Revert from this very message even inside a turn, keeping the turn's earlier steps (default: false, which goes back to the prompt that started the turn). A step is one message, so its tool calls and their results go together",
  }),
  files: Schema.optional(Schema.Boolean).annotate({
    description:
      "Also revert the file changes the reverted messages made (default: true). With false, only the messages are reverted: no snapshot is taken and no file is touched, so a later unrevert restores messages only",
  }),
})
export type RevertInput = Schema.Schema.Type<typeof RevertInput>

/** The files stay as they are. The message says why. */
export class UndoRefused extends Schema.TaggedErrorClass<UndoRefused>()("UndoRefused", {
  message: Schema.String,
}) {}

export interface Interface {
  readonly revert: (
    input: RevertInput,
  ) => Effect.Effect<Session.Info, Session.BusyError | UndoRefused | MessageHistoryState.Error>
  readonly unrevert: (input: { sessionID: SessionID }) => Effect.Effect<Session.Info, Session.BusyError | MessageHistoryState.Error>
  readonly apply: (input: { sessionID: SessionID }) => Effect.Effect<Session.Info, Session.BusyError | MessageHistoryState.Error>
  readonly cleanup: (session: Session.Info) => Effect.Effect<void, MessageHistoryState.Error>
  /** Lets a pending revert stand beside a message about to be stored that starts no turn. The revert does not take it. */
  readonly keep: (session: Session.Info, messageID: MessageID) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionRevert") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const snap = yield* Snapshot.Service
    const storage = yield* Storage.Service
    const events = yield* EventV2Bridge.Service
    const summary = yield* SessionSummary.Service
    const state = yield* SessionRunState.Service
    const database = yield* Database.Service
    const jobs = yield* BackgroundJob.Service

    const withWritableHistory = <A, E, R>(sessionID: SessionID, work: Effect.Effect<A, E, R>) =>
      OwnerQuiescence.activity(Effect.gen(function* () {
        // Cleanup may have been given a stale Session.Info. Leave its native revert semantics intact.
        const row = yield* database.db
          .select({ metadata: SessionTable.metadata })
          .from(SessionTable)
          .where(eq(SessionTable.id, sessionID))
          .get()
          .pipe(Effect.orDie)
        yield* MessageHistoryState.assertWritable({ id: sessionID, metadata: row?.metadata ?? undefined })
        return yield* work
      }))

    // Messages only: nothing is snapshotted, diffed or written. A revert that already put files back keeps its
    // snapshot, because those files are still put back and unrevert is the only way to restore them.
    const revertMessages = Effect.fnUntraced(function* (
      session: Session.Info,
      rev: NonNullable<Session.Info["revert"]>,
    ) {
      const { snapshot, diff, kept } = session.revert ?? {}
      yield* sessions.setRevert({
        sessionID: session.id,
        revert: { ...rev, ...(snapshot && { snapshot, diff }), kept },
        summary: session.summary,
      })
      return yield* sessions.get(session.id).pipe(Effect.orDie)
    })

    const refuse = Effect.fnUntraced(function* (sessionID: SessionID, reason: string, background?: string) {
      const message = [reason, background].filter(Boolean).join("\n")
      yield* events.publish(Session.Event.Error, {
        sessionID,
        error: new NamedError.Unknown({ message }).toObject(),
      })
      return yield* new UndoRefused({ message })
    })

    const revert = Effect.fn("SessionRevert.revert")(function* (input: RevertInput) {
      yield* state.assertNotBusy(input.sessionID)
      const undone = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
      const at = undone.revert?.kept?.indexOf(input.messageID) ?? -1
      if (undone.revert && at >= 0) {
        // It was stored beside the open undo. Moving the undo up to it would bring the undone turn back, so it and what
        // was stored after it join the undo instead.
        yield* sessions.setRevert({
          sessionID: input.sessionID,
          revert: { ...undone.revert, kept: at ? undone.revert.kept?.slice(0, at) : undefined },
          summary: undone.summary,
        })
        return yield* sessions.get(input.sessionID).pipe(Effect.orDie)
      }
      if (input.files === false && !input.partID) {
        // A prompt is its own revert point, so reading it alone avoids loading the whole session.
        const target = yield* MessageV2.get(input).pipe(
          Effect.provideService(Database.Service, database),
          Effect.option,
        )
        if (Option.isSome(target) && (target.value.info.role === "user" || input.exact))
          return yield* revertMessages(undone, { messageID: input.messageID })
      }
      const all = yield* sessions.messages({ sessionID: input.sessionID }).pipe(Effect.orDie)
      let lastUser: SessionV1.User | undefined
      const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)

      let rev: Session.Info["revert"]
      let crossesGap = false
      const patches: Snapshot.Patch[] = []
      // The start of the first reverted step. A step that only hid files from the snapshots has no patch.
      let first: SessionV1.StepStartPart | undefined
      // A subagent command or a "!" command runs outside any step, so no snapshot was taken right before it.
      let outside = false
      let since: number | undefined
      const steps: { start: string; end?: string; files: string[] }[] = []
      const starts: { hash: string; step: number }[] = []
      for (const msg of all) {
        if (msg.info.role === "user") lastUser = msg.info
        const remaining = []
        let start: SessionV1.StepStartPart | undefined
        let stepSkipped = false
        // The current step has no snapshot from its start. It then either ran no tool, or snapshots were off or failed.
        let blank = false
        for (const part of msg.parts) {
          const skipped = input.files !== false && skippedSnapshot(part)
          if (part.type === "step-start") blank = !part.snapshot
          if (part.type === "step-finish") blank = false
          if (rev) {
            crossesGap ||= skipped
            if (part.type === "step-start") {
              first ??= part
              if (part.snapshot) starts.push({ hash: part.snapshot, step: patches.length })
            }
            if (part.type === "tool" && !first) outside = true
            if (part.type === "tool" && blank) starts.push({ hash: "", step: patches.length })
            if (part.type === "patch") patches.push(part)
            continue
          }

          if (part.type === "step-start") {
            stepSkipped = false
            start = part
          }
          stepSkipped ||= skipped
          if ((msg.info.id === input.messageID && !input.partID) || part.id === input.partID) {
            const partID = remaining.some((item) => ["text", "tool"].includes(item.type)) ? input.partID : undefined
            rev = {
              messageID: !partID && !input.exact && lastUser ? lastUser.id : msg.info.id,
              partID,
            }
            // File patches operate on whole steps even when the transcript cutoff is inside one.
            crossesGap = stepSkipped
            first = start
            outside = part.type === "tool" && !start
            since = msg.info.time.created
          }
          if (!rev && part.type === "step-start" && part.snapshot) steps.push({ start: part.snapshot, files: [] })
          if (!rev && part.type === "tool" && blank) steps.push({ start: "", files: [] })
          const step = steps.at(-1)
          if (!rev && step && start?.snapshot === step.start && part.type === "step-finish") step.end = part.snapshot
          if (!rev && step && part.type === "patch" && part.hash === step.start) step.files.push(...part.files)
          if (part.type === "step-finish") {
            stepSkipped = false
            start = undefined
          }
          remaining.push(part)
        }
      }

      if (!rev) return session
      if (input.files === false) return yield* revertMessages(session, rev)
      if (crossesGap) {
        return yield* refuse(
          input.sessionID,
          "No undo snapshot exists for a step in this revert. Use Revert messages to keep file changes.",
        )
      }

      // Before the files are read: a command that goes on would write over what this puts back.
      const calls = jobsIn(all, rev)
      const changing = ToolBackground.changing(input.sessionID, calls)
      if (changing.length)
        return yield* refuse(
          input.sessionID,
          `No file was changed, because this still runs in the background and may change files: ${named(changing)}. Undo again once it has ended, or use Revert messages to keep file changes.`,
        )
      const background = yield* ToolBackground.stopUndone(jobs, input.sessionID, calls)
      if (background.stuck.length)
        return yield* refuse(
          input.sessionID,
          `No file was changed, because this command did not stop within ${ToolTimeout.format(background.wait)} and could write over them: ${named(background.stuck)}. Undo again once it has ended, or use Revert messages to keep file changes.`,
          backgroundNotice(background),
        )
      rev.snapshot = session.revert?.snapshot || (yield* snap.track(input.sessionID))
      // Empty means it failed, undefined that snapshots are off. Without it nothing could bring the current files back.
      if (rev.snapshot === "" && patches.length)
        return yield* refuse(
          input.sessionID,
          "No undo snapshot could be taken of the current files, so no file was changed. Use Revert messages to keep file changes.",
          backgroundNotice(background),
        )
      const last: Step | undefined = steps.at(-1)
      if (outside) starts.push({ hash: last?.end ?? last?.start ?? "", step: 0 })
      const result = yield* snap.revert(
        patches,
        { first: first?.snapshot ?? "", starts, steps, since },
        { id: input.sessionID, title: session.title },
        session.revert?.snapshot
          ? {
              snapshot: session.revert.snapshot,
              patches: undonePatches(
                all.slice(all.findIndex((msg) => msg.info.id === session.revert?.messageID)),
                session.revert,
              ),
            }
          : undefined,
      )
      yield* report(input.sessionID, "Undo", result, backgroundNotice(background))
      if (rev.snapshot) rev.diff = yield* snap.diff(rev.snapshot)
      const index = all.findIndex((msg) => msg.info.id === rev.messageID)
      const range = index < 0 ? [] : all.slice(index)
      const diffs = yield* summary.computeDiff({ messages: range })
      if (diffs !== undefined) {
        yield* storage.write(["session_diff", input.sessionID], diffs).pipe(Effect.ignore)
        yield* events.publish(Session.Event.Diff, { sessionID: input.sessionID, diff: diffs })
      }
      yield* sessions.setRevert({
        sessionID: input.sessionID,
        revert: { ...rev, kept: session.revert?.kept },
        summary:
          diffs === undefined
            ? undefined
            : {
                additions: diffs.reduce((sum, x) => sum + x.additions, 0),
                deletions: diffs.reduce((sum, x) => sum + x.deletions, 0),
                files: diffs.length,
              },
      })
      return yield* sessions.get(input.sessionID).pipe(Effect.orDie)
    })

    const report = Effect.fnUntraced(function* (
      sessionID: SessionID,
      action: "Undo" | "Redo",
      result: Snapshot.Undone,
      background?: string,
    ) {
      const notice = [
        result.undo && takenAway(action, result.undo),
        result.unfinished && unfinished[action][result.unfinished],
        background,
      ]
        .filter(Boolean)
        .join("\n")
      if (!result.kept.length && !result.unfinished) {
        if (notice) yield* events.publish(TuiEvent.ToastShow, { message: notice, variant: "info", duration: 10_000 })
        return
      }
      const ctx = yield* InstanceState.context
      const lines = [...Map.groupBy(result.kept, (item) => item.reason)].map(([reason, items]) => {
        const names = items.map((item) =>
          reason === "outside" ? item.file : path.relative(ctx.worktree, item.file).replaceAll(path.sep, "/"),
        )
        const listed = names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "")
        const name = action === "Undo" ? "Revert" : action
        if (reason === "lost") return `${name} failed on ${count(names.length)}, now missing: ${listed}`
        if (reason === "changed") return `${name} failed on ${count(names.length)} and changed the content: ${listed}`
        if (reason === "absent") return `${name} could not restore ${count(names.length)}, still missing: ${listed}`
        if (reason === "replaced")
          return `${name} replaced ${count(names.length)} by a folder, because a later step had files in it: ${listed}`
        return `${name} kept ${count(names.length)} as is because ${keptReasons[reason]}: ${listed}`
      })
      // One message, because the TUI shows only the last.
      yield* events.publish(Session.Event.Error, {
        sessionID,
        error: new NamedError.Unknown({ message: [...lines, ...(notice ? [notice] : [])].join("\n") }).toObject(),
      })
    })

    const unrevert = Effect.fn("SessionRevert.unrevert")(function* (input: { sessionID: SessionID }) {
      yield* Effect.logInfo("unreverting", { sessionID: input.sessionID })
      yield* state.assertNotBusy(input.sessionID)
      const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
      if (!session.revert) return session
      if (session.revert.snapshot) {
        const target = yield* MessageV2.get({ sessionID: input.sessionID, messageID: session.revert.messageID }).pipe(
          Effect.provideService(Database.Service, database),
          Effect.option,
        )
        const undone = [...Option.toArray(target), ...(yield* newerThan(input.sessionID, session.revert.messageID))]
        const result = yield* snap.restore(session.revert.snapshot, undonePatches(undone, session.revert), {
          id: input.sessionID,
          title: session.title,
        })
        yield* report(input.sessionID, "Redo", result)
        if (result.unfinished === "open") {
          // Stored again as it is, so that a client which already shows the undo as gone hears that it is not.
          yield* sessions.setRevert({ sessionID: input.sessionID, revert: session.revert, summary: session.summary })
          return yield* sessions.get(input.sessionID).pipe(Effect.orDie)
        }
      }
      yield* sessions.clearRevert(input.sessionID)
      return yield* sessions.get(input.sessionID).pipe(Effect.orDie)
    })

    const newerThan = Effect.fnUntraced(function* (sessionID: SessionID, messageID: MessageID) {
      const result: SessionV1.WithParts[] = []
      let after: string = messageID
      while (true) {
        const page = yield* MessageV2.page({ sessionID, limit: 100, after }).pipe(
          Effect.provideService(Database.Service, database),
          Effect.orDie,
        )
        result.push(...page.items)
        if (!page.more || !page.cursor) return result
        after = page.cursor
      }
    })

    const cleanup = Effect.fn("SessionRevert.cleanup")(function* (session: Session.Info) {
      if (!session.revert) return
      const sessionID = session.id
      const messageID = session.revert.messageID
      // Prompt admission runs this inside its write transaction, so it reads only the reverted tail, not the history.
      const target = Option.getOrUndefined(
        yield* MessageV2.get({ sessionID, messageID }).pipe(
          Effect.provideService(Database.Service, database),
          Effect.option,
        ),
      )
      const kept = new Set(session.revert.kept)
      const newer = target ? (yield* newerThan(sessionID, messageID)).filter((msg) => !kept.has(msg.info.id)) : []
      const remove = target ? [...(session.revert.partID ? [] : [target]), ...newer] : []
      for (const msg of remove) {
        yield* sessions.removeMessage({ sessionID, messageID: msg.info.id })
      }
      if (session.revert.partID && target) {
        const partID = session.revert.partID
        const idx = target.parts.findIndex((part) => part.id === partID)
        if (idx >= 0) {
          const removeParts = target.parts.slice(idx)
          target.parts = target.parts.slice(0, idx)
          for (const part of removeParts) {
            yield* sessions.removePart({ sessionID, messageID: target.info.id, partID: part.id })
          }
        }
      }
      yield* sessions.clearRevert(sessionID)
    })

    const keep: Interface["keep"] = Effect.fn("SessionRevert.keep")(function* (session, messageID) {
      if (!session.revert) return
      yield* sessions.setRevert({
        sessionID: session.id,
        revert: { ...session.revert, kept: [...(session.revert.kept ?? []), messageID] },
        summary: session.summary,
      })
    })

    const apply = Effect.fn("SessionRevert.apply")(function* (input: { sessionID: SessionID }) {
      yield* state.assertNotBusy(input.sessionID)
      yield* cleanup(yield* sessions.get(input.sessionID).pipe(Effect.orDie))
      return yield* sessions.get(input.sessionID).pipe(Effect.orDie)
    })

    return Service.of({
      revert: (input) => withWritableHistory(input.sessionID, Effect.scoped(revert(input))),
      unrevert: (input) => withWritableHistory(input.sessionID, unrevert(input)),
      apply: (input) => withWritableHistory(input.sessionID, apply(input)),
      cleanup: (session) => withWritableHistory(session.id, cleanup(session)),
      keep,
    })
  }),
)

/** The patches that `rev` undid, of its message and the later ones. In the message itself, an undo can begin at a part. */
const undonePatches = (messages: SessionV1.WithParts[], rev: NonNullable<Session.Info["revert"]>): Snapshot.Patch[] =>
  messages.flatMap(({ info, parts }) => {
    const from = info.id === rev.messageID ? parts.findIndex((part) => part.id === rev.partID) : 0
    return parts.slice(Math.max(from, 0)).filter((part) => part.type === "patch")
  })

/** The jobs of the calls a revert to `rev` takes back. */
function jobsIn(messages: SessionV1.WithParts[], rev: NonNullable<Session.Info["revert"]>): Set<string> {
  const index = messages.findIndex((msg) => msg.info.id === rev.messageID)
  const parts = index < 0 ? [] : messages.slice(index).flatMap((msg) => msg.parts)
  return new Set(
    parts.slice(Math.max(0, parts.findIndex((part) => part.id === rev.partID))).flatMap((part) => {
      const id: unknown = part.type === "tool" && part.state.status !== "pending" ? part.state.metadata?.jobId : undefined
      return typeof id === "string" ? [id] : []
    }),
  )
}

type Named = Pick<ToolBackground.Running, "tool" | "command">

const named = (calls: readonly Named[]) =>
  calls
    .slice(0, 3)
    .map(({ tool, command }) => {
      const text = tool === "bash" ? command : `${tool} ${command}`
      return text.length > 60 ? `${text.slice(0, 59)}…` : text
    })
    .join(", ") + (calls.length > 3 ? ` and ${calls.length - 3} more` : "")

function backgroundNotice(background: { readonly stopped: readonly Named[]; readonly left: readonly Named[] }) {
  return [
    ...(background.stopped.length ? [`Undo stopped in the background: ${named(background.stopped)}`] : []),
    ...(background.left.length ? [`Still running in the background: ${named(background.left)}`] : []),
  ].join("\n")
}

const unfinished = {
  Redo: {
    open:
      "The redo is not finished, so the undo stays open. Redo again to bring back the rest. A new prompt deletes the undone messages for good.",
    gone: "The files were not brought back, because the snapshot from before the undo is gone. Only the messages came back.",
  },
  // An undo to another message first puts back what the open one undid. A redo of one of several prompts is one, too.
  Undo: {
    open: "The files undone before could not all be put back first. A redo of all undone messages tries again.",
    gone: "The files undone before were not put back first, because the snapshot from before that undo is gone.",
  },
}

const count = (files: number) => (files === 1 ? "1 file" : `${files} files`)

function takenAway(action: "Undo" | "Redo", undo: NonNullable<Snapshot.Undone["undo"]>) {
  const parts = [
    ...(undo.removed ? [`removed ${count(undo.removed)}`] : []),
    ...(undo.changed ? [`changed ${undo.removed ? undo.changed : count(undo.changed)} back`] : []),
    ...(undo.overwritten ? [`overwrote later edits in ${count(undo.overwritten)}`] : []),
  ]
  const text = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]
  return `${action} ${text}. For ${recoverDays} days, get the content back with: opencode recover ${undo.id}`
}

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [
    Database.node,
    Session.node,
    Snapshot.node,
    Storage.node,
    EventV2Bridge.node,
    SessionSummary.node,
    SessionRunState.node,
    BackgroundJob.node,
  ],
})

export * as SessionRevert from "./revert"
