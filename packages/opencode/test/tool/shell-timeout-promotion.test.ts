import { describe, expect } from "bun:test"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ShellBackgroundEvent } from "@opencode-ai/schema/shell-background-event"
import { Clock, Deferred, Effect, Fiber, Schema } from "effect"
import { TestClock } from "effect/testing"
import { ChildProcessSpawner, make, type ChildProcessHandle } from "effect/unstable/process/ChildProcessSpawner"
import path from "node:path"
import { Agent } from "@/agent/agent"
import { BackgroundJob } from "@/background/job"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Plugin } from "@/plugin"
import { MessageID, SessionID } from "@/session/schema"
import { ShellTool } from "@/tool/shell"
import { Truncate } from "@/tool/truncate"
import { TestInstance } from "../fixture/fixture"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      CrossSpawnSpawner.node,
      FSUtil.node,
      Plugin.node,
      Truncate.node,
      Config.node,
      Agent.node,
      RuntimeFlags.node,
      BackgroundJob.node,
      EventV2Bridge.node,
    ]),
  ),
)

const backgroundTimeout = 60_000

describe.skipIf(process.platform === "win32")("tool.shell timeout promotion", () => {
  it.instance(
    "preserves late stdout and enforces the cap when Bash exits during timeout promotion",
    () =>
      Effect.gen(function* () {
        const instance = yield* TestInstance
        const write = (name: string) => Effect.promise(() => Bun.write(path.join(instance.directory, name), ""))
        const exists = (name: string) => Effect.promise(() => Bun.file(path.join(instance.directory, name)).exists())
        const jobs = yield* BackgroundJob.Service
        const events = yield* EventV2Bridge.Service
        const plugins = yield* Plugin.Service
        yield* plugins.init()

        const promotion = yield* Deferred.make<string>()
        const releasePromotion = yield* Deferred.make<void>()
        const spawned = yield* Deferred.make<ChildProcessHandle>()
        const nativeExit = yield* Deferred.make<void>()
        const exited = yield* Deferred.make<typeof ShellBackgroundEvent.Exited.data.Type>()
        const clock = yield* TestClock.make()
        const spawner = yield* ChildProcessSpawner
        const observe = make((command) =>
          Effect.gen(function* () {
            const policy = yield* CrossSpawnSpawner.ExitBeforeStdioClose
            return yield* spawner.spawn(command).pipe(
              Effect.provideService(
                CrossSpawnSpawner.ExitBeforeStdioClose,
                policy &&
                  Effect.gen(function* () {
                    // Run the real policy to its first suspension before letting promotion resume.
                    const decision = yield* policy.pipe(Effect.forkChild({ startImmediately: true }))
                    yield* Deferred.succeed(nativeExit, undefined)
                    return yield* Fiber.join(decision)
                  }),
              ),
              Effect.tap((handle) => Deferred.succeed(spawned, handle)),
            )
          }),
        )
        const unsubscribe = yield* events.listen((event) =>
          event.type === ShellBackgroundEvent.Exited.type
            ? Deferred.succeed(exited, Schema.decodeUnknownSync(ShellBackgroundEvent.Exited.data)(event.data)).pipe(
                Effect.asVoid,
              )
            : Effect.void,
        )
        yield* Effect.addFinalizer(() => unsubscribe)
        const tool = yield* ShellTool.pipe(
          Effect.provideService(ChildProcessSpawner, observe),
          Effect.provideService(BackgroundJob.Service, {
            ...jobs,
            promote: (id) =>
              Deferred.succeed(promotion, id).pipe(
                Effect.andThen(Deferred.await(releasePromotion)),
                Effect.andThen(jobs.promote(id)),
              ),
          }),
          Effect.flatMap((info) => info.init()),
        )

        // The process-substitution supervisor reaps the holder even when the group is signalled at the cap.
        const command = `exec 3>&1
read -r < <(
  exec 2>/dev/null
  : >holder-started
  if [[ -e release-holder ]]; then : >holder-reaped; exit 0; fi
  (
    trap 'exit 0' TERM
    until [[ -e write-late || -e release-holder ]]; do sleep 0.02; done
    if [[ -e release-holder ]]; then exit 0; fi
    printf 'late stdout\n' >&3
    until [[ -e release-holder ]]; do sleep 0.02; done
  ) &
  holder=$!
  exec 3>&-
  trap 'wait "$holder"; : >holder-reaped; exit 0' TERM
  printf 'ready\n'
  wait "$holder"
  : >holder-reaped
) || exit 1
exec 3>&-
printf 'initial stdout\n'
: >shell-ready
until [[ -e exit-shell || -e release-holder ]]; do sleep 0.02; done`

        yield* Effect.acquireUseRelease(
          Effect.void,
          () =>
            Effect.gen(function* () {
              const call = yield* tool
                .execute(
                  { command, timeout: 100 },
                  {
                    sessionID: SessionID.make("ses_test"),
                    messageID: MessageID.make("msg_test"),
                    callID: "call_timeout_promotion",
                    agent: "build",
                    abort: AbortSignal.any([]),
                    messages: [],
                    metadata: () => Effect.void,
                    ask: () => Effect.void,
                  },
                )
                .pipe(
                  Effect.provideService(Clock.Clock, clock),
                  Effect.forkScoped({ startImmediately: true }),
                )

              yield* Effect.raceFirst(
                pollWithTimeout(
                  exists("shell-ready").pipe(Effect.map((ready) => (ready ? true : undefined))),
                  "Bash did not start the stdout holder",
                ),
                Fiber.join(call).pipe(
                  Effect.flatMap((result) => Effect.die(new Error(`Bash returned before readiness: ${result.output}`))),
                ),
              )
              const handle = yield* awaitWithTimeout(Deferred.await(spawned), "no live Bash handle")
              yield* clock.adjust(1_000)
              const id = yield* awaitWithTimeout(Deferred.await(promotion), "timeout did not enter promotion")
              expect(yield* handle.isRunning).toBe(true)
              yield* write("exit-shell")
              yield* awaitWithTimeout(Deferred.await(nativeExit), "Bash did not reach its native exit policy")
              expect(yield* handle.isRunning).toBe(false)
              yield* Deferred.succeed(releasePromotion, undefined)

              const result = yield* awaitWithTimeout(Fiber.join(call), "timeout promotion did not return")
              expect(result.metadata).toMatchObject({ background: true, jobId: id, exit: null })
              if (!("outputPath" in result.metadata)) throw new Error("promoted Bash did not return a log path")
              const outputPath = result.metadata.outputPath
              const readOutput = Effect.promise(() => Bun.file(outputPath).text())
              yield* write("write-late")
              yield* pollWithTimeout(
                readOutput.pipe(Effect.map((output) => (output.includes("late stdout\n") ? output : undefined))),
                "late stdout from the inherited writer did not reach the background log",
              )
              expect(yield* exists("holder-reaped")).toBe(false)
              yield* clock.adjust(backgroundTimeout)

              const exit = yield* awaitWithTimeout(
                Deferred.await(exited),
                "promoted Bash did not reach its cap while the inherited stdout writer was still open",
              )
              expect(exit).toMatchObject({ id, status: "timeout", output: "initial stdout\nlate stdout\n" })
              expect(yield* readOutput).toBe("initial stdout\nlate stdout\n")
              yield* awaitWithTimeout(jobs.wait({ id }), "timed-out Bash job did not settle")
            }),
          () =>
            Effect.gen(function* () {
              yield* write("release-holder")
              yield* Deferred.succeed(releasePromotion, undefined)
              if (!(yield* exists("holder-started"))) return
              yield* pollWithTimeout(
                exists("holder-reaped").pipe(Effect.map((reaped) => (reaped ? true : undefined))),
                "stdout holder was not reaped",
                "1 second",
              )
            }).pipe(Effect.orDie),
        )
      }),
    { config: { shell: "/bin/bash", bash_background: { timeout: backgroundTimeout } } },
  )
})
