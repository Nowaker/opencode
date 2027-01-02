import { expect, spyOn } from "bun:test"
import { Database } from "@opencode-ai/core/database/database"
import { Deferred, Effect, Fiber } from "effect"
import { BackgroundTask } from "@/session/background-task"
import { SessionPause } from "@/session/pause"
import { SessionPrompt } from "@/session/prompt"
import { Session } from "@/session/session"
import { awaitWithTimeout, pollWithTimeout } from "../lib/effect"
import { it, withSession } from "./approved-action-fixture"

it.instance("unpause delivers a native answer that commits between preflight and the pause clear", () =>
  withSession(({ llm, sessionID: parentID }) => Effect.gen(function* () {
    const sessions = yield* Session.Service
    const prompts = yield* SessionPrompt.Service
    const pauses = yield* SessionPause.Service
    const { db } = yield* Database.Service
    const pause = yield* prompts.pause({ sessionID: parentID, source: { kind: "tui" } })
    const child = yield* sessions.create({ parentID, title: "Child with no live notifier" })
    yield* BackgroundTask.write(sessions, db, child.id, { parentSessionID: parentID, jobID: child.id })

    const reached = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const mutate = pauses.mutate
    let armed = true
    const gate = spyOn(pauses, "mutate").mockImplementation((input, change) => {
      if (!armed || input.sessionID !== parentID) return mutate(input, change)
      armed = false
      return Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(release)), Effect.andThen(mutate(input, change)))
    })
    yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined).pipe(Effect.andThen(Effect.sync(() => gate.mockRestore()))))

    const unpause = yield* prompts.unpause({ sessionID: parentID, expectedPauseAt: pause.pause.at }).pipe(Effect.forkScoped)
    yield* awaitWithTimeout(Deferred.await(reached), "unpause never reached the write boundary", "10 seconds")
    yield* llm.text("Finished while unpause waited")
    const answer = yield* prompts.prompt({
      sessionID: child.id, agent: "build", parts: [{ type: "text", text: "Finish the child work" }],
    })
    yield* llm.text("Acknowledged the child")
    yield* Deferred.succeed(release, undefined)
    expect(yield* awaitWithTimeout(Fiber.join(unpause), "unpause did not finish", "10 seconds")).toMatchObject({ changed: true })

    const history = yield* pollWithTimeout(sessions.messages({ sessionID: parentID }).pipe(Effect.map((messages) =>
      messages.some(({ info }) => info.role === "assistant" && info.finish === "stop") ? messages : undefined,
    )), "the parent never answered the recovered prompt", "10 seconds")
    expect(history.flatMap(({ parts }) => parts.flatMap((part) =>
      part.type === "text" && part.metadata?.[BackgroundTask.RESULT_KEY] ? [part.metadata[BackgroundTask.RESULT_KEY]] : [],
    ))).toEqual([{ sessionID: child.id, messageID: answer.info.id }])
  })),
)
