import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import type { Hooks } from "@opencode-ai/plugin"
import { Effect, Fiber, Layer, Context, Option, Schema, Scope } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseTransaction } from "@opencode-ai/core/database/transaction"
import { MessageTable, SessionTable } from "@opencode-ai/core/session/sql"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { and, eq, or, sql } from "drizzle-orm"
import { EventV2Bridge } from "@/event-v2-bridge"
import { OwnerQuiescence } from "@/owner/quiescence"
import { Plugin } from "@/plugin"
import { MessageHistoryState } from "@/session/message-history-state"
import { Snapshot } from "../snapshot"
import { recoverDays } from "../snapshot/removed"
import { keptReasons, type Step } from "../snapshot/revert"
import { TuiEvent } from "@/server/tui-event"
import { Storage } from "@/storage/storage"
import { FileWork } from "./file-work"
import { LiveEvents } from "./live-events"
import { Session } from "./session"
import { MessageV2 } from "./message-v2"
import { ParkedChildRecovery } from "./parked-child-recovery"
import { ParkedChildResubmission } from "./parked-child-resubmission"
import { SessionID, MessageID, PartID } from "./schema"
import { SessionRunState } from "./run-state"
import { SessionSummary } from "./summary"
import { BackgroundJob } from "@/background/job"
import { ToolBackground } from "@/tool/background"
import { ToolTimeout } from "@/tool/timeout"
import { skippedSnapshot } from "./snapshot-gap"
import { InstanceState } from "@/effect/instance-state"
import { isRecord } from "@/util/record"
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
  readonly unrevert: (
    input: { sessionID: SessionID },
    /** Told what was stored beside the undo, once the undo is gone. Not told when it stays open. */
    closed?: (kept: readonly MessageID[]) => void,
  ) => Effect.Effect<Session.Info, Session.BusyError | MessageHistoryState.Error>
  readonly apply: (input: { sessionID: SessionID }) => Effect.Effect<Session.Info, Session.BusyError | MessageHistoryState.Error>
  readonly cleanup: (session: Session.Info) => Effect.Effect<void, MessageHistoryState.Error>
  /** `cleanup` of the session as it is stored, in a transaction of its own, so that no message stored meanwhile is lost. */
  readonly settle: (
    sessionID: SessionID,
    /** Asked once an undo or a redo that is still at work is over and nobody else writes. When it holds, the revert stays open. */
    unless?: () => boolean,
  ) => Effect.Effect<void, MessageHistoryState.Error>
  /**
   * Lets a pending revert stand beside a message about to be stored that starts no turn now. The revert does not take it.
   * One without `noReply` asked for a turn, which a redo gives it (`SessionPrompt.answerKept`).
   */
  readonly keep: (session: Session.Info, messageID: MessageID) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionRevert") {}

/** How long a plugin may take to say where missing snapshots are, in milliseconds. */
export const FetchWait = Context.Reference<number>("@opencode/SessionRevert/FetchWait", { defaultValue: () => 10_000 })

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
    const live = yield* LiveEvents.Service
    const plugin = yield* Plugin.Service
    const scope = yield* Scope.Scope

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

    // The publication lease comes before the write lock, as in SessionPause.mutate: taken inside the transaction it would
    // wait for a live view being attached, which waits for that transaction to read the session.
    const inTransaction = <A, E, R>(sessionID: SessionID, work: Effect.Effect<A, E, R>) =>
      live.guard(sessionID, DatabaseTransaction.batch(database.db, work)).pipe(Effect.orDie)

    // Every message stored beside an open revert is added to its `kept`, so that is read and written in one transaction.
    const updateRevert = (
      sessionID: SessionID,
      update: (session: Session.Info) => Effect.Effect<Pick<Session.Info, "revert" | "summary"> | undefined>,
    ) =>
      inTransaction(
        sessionID,
        Effect.gen(function* () {
          const next = yield* update(yield* sessions.get(sessionID).pipe(Effect.orDie))
          if (next) yield* sessions.setRevert({ sessionID, revert: next.revert, summary: next.summary })
        }),
      ).pipe(Effect.andThen(sessions.get(sessionID).pipe(Effect.orDie)))

    // Messages only: nothing is snapshotted, diffed or written. A revert that already put files back keeps its
    // snapshot, because those files are still put back and unrevert is the only way to restore them.
    const revertMessages = (sessionID: SessionID, rev: NonNullable<Session.Info["revert"]>) =>
      updateRevert(sessionID, (session) => {
        const { snapshot, diff, kept } = session.revert ?? {}
        return Effect.succeed({ revert: { ...rev, ...(snapshot && { snapshot, diff }), kept }, summary: session.summary })
      })

    const report = (sessionID: SessionID, message: string) =>
      events.publish(Session.Event.Error, { sessionID, error: new NamedError.Unknown({ message }).toObject() })

    const refuse = Effect.fnUntraced(function* (sessionID: SessionID, reason: string, background?: string) {
      const message = [reason, background].filter(Boolean).join("\n")
      yield* report(sessionID, message)
      return yield* new UndoRefused({ message })
    })

    /**
     * What to say when another machine still has snapshots that an undo or a redo needs, which also has them fetched.
     * Undefined when they are all here, or when no machine has them: then it does what it can without them.
     */
    const filesElsewhere = Effect.fnUntraced(function* (
      session: Session.Info,
      action: "undo" | "redo",
      snapshots: readonly string[],
    ) {
      const machines = machinesWithFiles(session)
      if (!machines.length) return
      const missing = yield* snap.missing([...new Set(snapshots.filter(Boolean))])
      if (!missing.length) return
      const unanswered: FetchAnswer = {}
      // The fetch goes on when its answer comes too late.
      const asked = yield* plugin
        .trigger("snapshot.fetch", { sessionID: session.id, machines, snapshots: missing }, unanswered)
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("missing snapshots could not be asked for", { sessionID: session.id, cause }).pipe(Effect.as<FetchAnswer>({})),
          ),
          Effect.forkIn(scope, { startImmediately: true }),
        )
      const answer = yield* Fiber.join(asked).pipe(Effect.timeoutOption(yield* FetchWait))
      const found = Option.isSome(answer) ? answer.value.machines : undefined
      if (found && !found.length) return
      return stillElsewhere(action, found ?? machines.map((name) => ({ name })))
    })

    const revert = Effect.fn("SessionRevert.revert")(function* (input: RevertInput) {
      yield* FileWork.hold(input.sessionID)
      yield* state.assertNotBusy(input.sessionID)
      const undone = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
      if (undone.revert?.kept?.includes(input.messageID)) {
        // It was stored beside the open undo. Moving the undo up to it would bring the undone turn back, so it and what
        // was stored after it join the undo instead.
        return yield* updateRevert(input.sessionID, ({ revert, summary }) => {
          const at = revert?.kept?.indexOf(input.messageID) ?? -1
          return Effect.succeed(
            revert && at >= 0 ? { revert: { ...revert, kept: at ? revert.kept?.slice(0, at) : undefined }, summary } : undefined,
          )
        })
      }
      if (input.files === false && !input.partID) {
        // A prompt is its own revert point, so reading it alone avoids loading the whole session.
        const target = yield* MessageV2.get(input).pipe(
          Effect.provideService(Database.Service, database),
          Effect.option,
        )
        if (Option.isSome(target) && (target.value.info.role === "user" || input.exact))
          return yield* revertMessages(input.sessionID, { messageID: input.messageID })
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
      if (input.files === false) return yield* revertMessages(input.sessionID, rev)
      if (crossesGap) {
        return yield* refuse(
          input.sessionID,
          "No undo snapshot exists for a step in this revert. Use Revert messages to keep file changes.",
        )
      }

      const working = FileWork.running(input.sessionID)
      if (working.length)
        return yield* refuse(
          input.sessionID,
          `No file was changed, because ${working.join(", ")} still runs and may change files. Undo again once it has ended, or use Revert messages to keep file changes.`,
        )
      const elsewhere = yield* filesElsewhere(session, "undo", [
        session.revert?.snapshot ?? "",
        ...(patches.some((patch) => patch.files.length)
          ? [
              first?.snapshot ?? "",
              ...starts.map((start) => start.hash),
              ...patches.map((patch) => patch.hash),
              ...steps.flatMap((step) => [step.start, step.end ?? ""]),
            ]
          : []),
      ])
      if (elsewhere)
        return yield* refuse(input.sessionID, `${elsewhere} Or use Revert messages to keep file changes.`)
      // Before the files are read: a command that goes on would write over what this puts back.
      const calls = jobsIn(all, rev)
      const changing = [
        ...ToolBackground.changing(input.sessionID, calls),
        ...(yield* ToolBackground.elsewhere(input.sessionID, calls)),
      ]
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
      // A prompt that came in during that wait ended the undo this goes on from, also if its turn has not begun yet. The
      // turn reads and changes the files this would put back.
      const newest = all.at(-1)
      // By its time, because that prompt also deletes what an open undo had taken back.
      const stored = newest
        ? newerThan(input.sessionID, MessageV2.cursor.encode({ id: newest.info.id, time: newest.info.time.created }))
        : Effect.succeed([])
      const busy = yield* state.assertNotBusy(input.sessionID).pipe(
        Effect.as(false),
        Effect.catchTag("SessionBusyError", () => Effect.succeed(true)),
      )
      const { revert: open } = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
      if (
        busy ||
        open?.messageID !== session.revert?.messageID ||
        open?.partID !== session.revert?.partID ||
        open?.snapshot !== session.revert?.snapshot ||
        (yield* stored).some(({ info }) =>
          info.role === "assistant" || (info.noReply !== true && !open?.kept?.includes(info.id)))
      )
        return yield* refuse(
          input.sessionID,
          "No file was changed, because the session went on while a background command was stopping. Undo again once the turn has ended, or use Revert messages to keep file changes.",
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
      yield* reportFiles(input.sessionID, "Undo", result, backgroundNotice(background))
      if (rev.snapshot) rev.diff = yield* snap.diff(rev.snapshot)
      const index = all.findIndex((msg) => msg.info.id === rev.messageID)
      const range = index < 0 ? [] : all.slice(index)
      const diffs = yield* summary.computeDiff({ messages: range })
      if (diffs !== undefined) {
        yield* storage.write(["session_diff", input.sessionID], diffs).pipe(Effect.ignore)
        yield* events.publish(Session.Event.Diff, { sessionID: input.sessionID, diff: diffs })
      }
      // Stopping commands and putting files back takes time. A notice stored meanwhile is no part of what is undone.
      const undo = rev
      return yield* updateRevert(
        input.sessionID,
        Effect.fnUntraced(function* (current) {
          const kept = new Set([...(current.revert?.kept ?? []), ...(yield* stored).map((msg) => msg.info.id)])
          return {
            revert: { ...undo, kept: kept.size ? [...kept] : undefined },
            summary:
              diffs === undefined
                ? undefined
                : {
                    additions: diffs.reduce((sum, x) => sum + x.additions, 0),
                    deletions: diffs.reduce((sum, x) => sum + x.deletions, 0),
                    files: diffs.length,
                  },
          }
        }),
      )
    })

    const reportFiles = Effect.fnUntraced(function* (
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
      yield* report(sessionID, [...lines, ...(notice ? [notice] : [])].join("\n"))
    })

    const unrevert = Effect.fn("SessionRevert.unrevert")(function* (
      input: { sessionID: SessionID },
      closed?: (kept: readonly MessageID[]) => void,
    ) {
      yield* Effect.logInfo("unreverting", { sessionID: input.sessionID })
      yield* FileWork.hold(input.sessionID)
      yield* state.assertNotBusy(input.sessionID)
      const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
      if (!session.revert) return session
      // Stored again as it is, so that a client which already shows the undo as gone hears that it is not.
      const stays = updateRevert(input.sessionID, ({ revert, summary }) => Effect.succeed(revert && { revert, summary }))
      if (session.revert.snapshot) {
        const working = FileWork.running(input.sessionID)
        if (working.length) {
          yield* report(
            input.sessionID,
            `No file was changed, because ${working.join(", ")} still runs and may change files. Redo again once it has ended.`,
          )
          return yield* stays
        }
        const elsewhere = yield* filesElsewhere(session, "redo", [session.revert.snapshot])
        if (elsewhere) {
          yield* report(input.sessionID, elsewhere)
          return yield* stays
        }
        const target = yield* MessageV2.get({ sessionID: input.sessionID, messageID: session.revert.messageID }).pipe(
          Effect.provideService(Database.Service, database),
          Effect.option,
        )
        const undone = [...Option.toArray(target), ...(yield* newerThan(input.sessionID, session.revert.messageID))]
        const result = yield* snap.restore(session.revert.snapshot, undonePatches(undone, session.revert), {
          id: input.sessionID,
          title: session.title,
        })
        yield* reportFiles(input.sessionID, "Redo", result)
        if (result.unfinished === "open") return yield* stays
      }
      // Read with the write: a message stored beside the undo until now is one of them, and a later one finds no undo.
      const kept = yield* inTransaction(
        input.sessionID,
        sessions.get(input.sessionID).pipe(
          Effect.orDie,
          Effect.flatMap(({ revert }) => sessions.clearRevert(input.sessionID).pipe(Effect.as(revert?.kept ?? []))),
        ),
      )
      closed?.(kept)
      return yield* sessions.get(input.sessionID).pipe(Effect.orDie)
    })

    const newerThan = Effect.fnUntraced(function* (sessionID: SessionID, position: string) {
      const result: SessionV1.WithParts[] = []
      let after = position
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

    /*
     * Prompt admission runs this inside its write transaction, which does not yield: it reads the reverted tail's IDs
     * and none of its messages. The removals stay in that transaction, about 8 statements per message, because a prompt
     * refused there must leave the whole tail in place for unrevert.
     */
    const cleanup = Effect.fn("SessionRevert.cleanup")(function* (session: Session.Info) {
      if (!session.revert) return
      const sessionID = session.id
      const { messageID, partID } = session.revert
      const newer = yield* MessageV2.idsAfter({ sessionID, messageID }).pipe(
        Effect.provideService(Database.Service, database),
        Effect.option,
      )
      if (Option.isSome(newer)) {
        const kept = new Set(session.revert.kept)
        const undone = newer.value.filter((id) => !kept.has(id))
        const removedIDs = new Set(partID ? undone : [messageID, ...undone])
        // A linked input is stored behind its original, so the tail has it already. Should a copy of the session have brought one in
        // front of it, its receipt names it: left behind, it would fail every later turn of the session. A fork has no receipts,
        // but refuses such a row. Only the rows since that input are asked for replies, never the whole history.
        const journal = ParkedChildResubmission.receipts(session)
        const strays = journal?.filter(({ sourceID, messageID }) => removedIDs.has(sourceID) && !removedIDs.has(messageID)) ?? []
        for (const receipt of strays) {
          const rows = yield* database.db.select({ id: MessageTable.id }).from(MessageTable).where(and(
            ParkedChildRecovery.storedSince(sessionID, receipt),
            or(eq(MessageTable.id, receipt.messageID), sql`json_extract(${MessageTable.data}, '$.parentID') = ${receipt.messageID}`),
          )).all().pipe(Effect.orDie)
          for (const { id } of rows) removedIDs.add(id)
        }
        for (const id of removedIDs) yield* sessions.removeMessage({ sessionID, messageID: id })
        if (journal?.some(({ messageID }) => removedIDs.has(messageID)))
          yield* ParkedChildResubmission.write(sessions, yield* sessions.get(sessionID).pipe(Effect.orDie),
            journal.filter(({ messageID }) => !removedIDs.has(messageID)))
        const parts = partID
          ? yield* MessageV2.parts(messageID).pipe(Effect.provideService(Database.Service, database))
          : []
        const index = parts.findIndex((part) => part.id === partID)
        for (const part of index >= 0 ? parts.slice(index) : [])
          yield* sessions.removePart({ sessionID, messageID, partID: part.id })
      }
      yield* sessions.clearRevert(sessionID)
    })

    const keep: Interface["keep"] = Effect.fn("SessionRevert.keep")(function* (session, messageID) {
      // Sent again under its ID, it is stored again and noted once.
      if (!session.revert || session.revert.kept?.includes(messageID)) return
      yield* sessions.setRevert({
        sessionID: session.id,
        revert: { ...session.revert, kept: [...(session.revert.kept ?? []), messageID] },
        summary: session.summary,
      })
    })

    // It deletes messages, so it waits for an undo or a redo that still reads them.
    const settle = Effect.fnUntraced(function* (sessionID: SessionID, unless?: () => boolean) {
      yield* FileWork.hold(sessionID)
      yield* inTransaction(
        sessionID,
        sessions.get(sessionID).pipe(
          Effect.orDie,
          Effect.flatMap((session) => (unless?.() ? Effect.void : cleanup(session))),
        ),
      )
    }, Effect.scoped)

    const apply = Effect.fn("SessionRevert.apply")(function* (input: { sessionID: SessionID }) {
      yield* state.assertNotBusy(input.sessionID)
      yield* settle(input.sessionID)
      return yield* sessions.get(input.sessionID).pipe(Effect.orDie)
    })

    return Service.of({
      revert: (input) => withWritableHistory(input.sessionID, Effect.scoped(revert(input))),
      unrevert: (input, closed) => withWritableHistory(input.sessionID, Effect.scoped(unrevert(input, closed))),
      apply: (input) => withWritableHistory(input.sessionID, apply(input)),
      cleanup: (session) => withWritableHistory(session.id, cleanup(session)),
      settle: (sessionID, unless) => withWritableHistory(sessionID, settle(sessionID, unless)),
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

type FetchAnswer = Parameters<NonNullable<Hooks["snapshot.fetch"]>>[1]

/** The machines that still have files of this copy of the session. An entry that came with a copy of another one names none. */
function machinesWithFiles(session: Session.Info): string[] {
  const vibeterm = session.metadata?.vibeterm
  const waiting = isRecord(vibeterm) ? vibeterm.filesWaiting : undefined
  if (!isRecord(waiting) || waiting.sessionId !== session.id || !isRecord(waiting.machines)) return []
  return Object.keys(waiting.machines)
}

function stillElsewhere(
  action: "undo" | "redo",
  machines: readonly { readonly name: string; readonly state?: "fetching" | "unreachable" }[],
) {
  const states = new Set(machines.map((machine) => machine.state))
  const files = `The files for this ${action} are still on`
  if (states.size > 1) {
    const each = machines.map(
      ({ name, state }) =>
        `${name}, which ${state === "unreachable" ? "cannot be reached now" : "they are being fetched from now"}`,
    )
    return `${files} ${each.join(", and on ")}. Nothing was changed. Try again later.`
  }
  const names = machines.map((machine) => machine.name).join(" and ")
  if (states.has("fetching"))
    return `${files} ${names}. Nothing was changed. They are being fetched now; try again in a moment.`
  if (states.has("unreachable"))
    return `${files} ${names}, which cannot be reached now. Nothing was changed. Try again once it is back.`
  return `${files} ${names}. Nothing was changed. Try again once they have arrived.`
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
    LiveEvents.node,
    Plugin.node,
  ],
})

export * as SessionRevert from "./revert"
