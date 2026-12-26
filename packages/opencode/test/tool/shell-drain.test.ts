import { describe, expect } from "bun:test"
import { constants } from "node:fs"
import { open, readFile, readlink } from "node:fs/promises"
import path from "node:path"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Cause, Clock, Deferred, Effect, Exit, Fiber, Stream } from "effect"
import { TestClock } from "effect/testing"
import {
  ChildProcessSpawner,
  ExitCode,
  makeHandle,
  make as makeSpawner,
  type ChildProcessHandle,
} from "effect/unstable/process/ChildProcessSpawner"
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

describe.skipIf(process.platform === "win32")("tool.shell drain", () => {
  // The command prints a line and then waits for `go`. `broken` replaces what the tool sees of its process.
  const pastItsLimit = (
    broken: (handle: ChildProcessHandle, ended: Effect.Effect<unknown>) => Partial<ChildProcessHandle>,
    exits: boolean,
  ) =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const fifo = path.join(instance.directory, "release.fifo")
      expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0)
      const gate = yield* Effect.acquireRelease(
        Effect.promise(() => open(fifo, constants.O_RDWR | constants.O_NONBLOCK)),
        (handle) => Effect.promise(() => handle.close()),
      )
      const printed = yield* Deferred.make<void>()
      const child = yield* Deferred.make<ChildProcessHandle>()
      const never = yield* Deferred.make<never>()
      const clock = yield* TestClock.make()
      const spawner = yield* ChildProcessSpawner
      const breaking = makeSpawner((command) =>
        spawner.spawn(command).pipe(
          Effect.tap((handle) => Deferred.succeed(child, handle)),
          Effect.map((handle) => makeHandle({ ...handle, ...broken(handle, Deferred.await(never)) })),
        ),
      )
      const tool = yield* ShellTool.pipe(
        Effect.flatMap((info) => info.init()),
        Effect.provideService(ChildProcessSpawner, breaking),
      )
      const plugins = yield* Plugin.Service
      yield* plugins.init()
      const call = yield* tool
        .execute(
          { command: "printf 'first line\\n'; read -r release <release.fifo; exit 3", timeout: 30_000 },
          {
            sessionID: SessionID.make("ses_test"),
            messageID: MessageID.make("msg_test"),
            callID: "call_past_its_limit",
            agent: "build",
            abort: AbortSignal.any([]),
            messages: [],
            ask: () => Effect.void,
            metadata: ({ metadata }) =>
              metadata?.output === "first line\n" ? Deferred.succeed(printed, undefined).pipe(Effect.asVoid) : Effect.void,
          },
        )
        .pipe(Effect.provideService(Clock.Clock, clock), Effect.exit, Effect.forkScoped({ startImmediately: true }))
      yield* awaitWithTimeout(Deferred.await(printed), "Bash printed nothing")
      const handle = yield* Deferred.await(child)
      yield* Effect.addFinalizer(() => handle.kill({ killSignal: "SIGKILL" }).pipe(Effect.ignore))
      if (exits) {
        yield* Effect.promise(() => gate.write("go\n"))
        expect(yield* awaitWithTimeout(handle.exitCode, "Bash did not exit")).toBe(ExitCode(3))
      }
      const exit = yield* awaitWithTimeout(
        Effect.raceFirst(Fiber.join(call), clock.adjust("1 second").pipe(Effect.forever)),
        "the call outlived its limit",
        "20 seconds",
      )
      const job = (yield* (yield* BackgroundJob.Service).list())[0]
      return { error: Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : undefined, exit, job }
    })

  it.instance(
    "a call whose output is never read to its end fails at its limit with the output so far",
    () =>
      Effect.gen(function* () {
        const { error, job } = yield* pastItsLimit(
          (handle, never) => ({ all: Stream.concat(handle.all, Stream.fromEffectDrain(never)) }),
          true,
        )
        expect(error).toContain("exited with code 3")
        expect(error).toContain("first line")
        expect(job?.status).toBe("cancelled")
      }),
    { config: { shell: "/bin/bash" } },
  )

  it.instance(
    "a call whose process is gone without an exit receipt fails at its limit with the output so far",
    () =>
      Effect.gen(function* () {
        const { error, job } = yield* pastItsLimit(
          (_, never) => ({ exitCode: never.pipe(Effect.as(ExitCode(0))), isRunning: Effect.succeed(true) }),
          true,
        )
        expect(error).toContain("without a completion receipt")
        expect(error).toContain("first line")
        expect(job?.status).toBe("cancelled")
      }),
    { config: { shell: "/bin/bash" } },
  )

  it.instance(
    "a call whose command cannot be stopped fails at its limit with the output so far",
    () =>
      Effect.gen(function* () {
        const { error, job } = yield* pastItsLimit((_, never) => ({ kill: () => never.pipe(Effect.asVoid) }), false)
        expect(error).toContain("could not be stopped")
        expect(error).toContain("first line")
        expect(job?.status).toBe("cancelled")
      }),
    { config: { shell: "/bin/bash", bash_background: { on_timeout: "kill" } } },
  )

  it.instance(
    "a command that is still running at its limit moves to the background as before",
    () =>
      Effect.gen(function* () {
        const { exit, job } = yield* pastItsLimit(() => ({}), false)
        expect(Exit.isSuccess(exit) && exit.value.metadata).toMatchObject({ background: true, jobId: job?.id })
        expect(job?.status).toBe("running")
      }),
    { config: { shell: "/bin/bash", bash_background: { timeout: false } } },
  )

  it.instance(
    "retains final Bash stdout and stderr when the first output preview stays blocked through exit",
    () =>
      Effect.gen(function* () {
        const instance = yield* TestInstance
        const fifo = path.join(instance.directory, "release.fifo")
        expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0)
        const gate = yield* Effect.acquireRelease(
          Effect.promise(() => open(fifo, constants.O_RDWR | constants.O_NONBLOCK)),
          (handle) => Effect.promise(() => handle.close()),
        )
        const previewStarted = yield* Deferred.make<string>()
        const releasePreview = yield* Deferred.make<void>()
        const child = yield* Deferred.make<ChildProcessHandle>()
        const abort = new AbortController()
        const spawner = yield* ChildProcessSpawner
        const observeSpawn = makeSpawner((command) =>
          spawner.spawn(command).pipe(Effect.tap((handle) => Deferred.succeed(child, handle))),
        )
        const tool = yield* ShellTool.pipe(
          Effect.flatMap((info) => info.init()),
          Effect.provideService(ChildProcessSpawner, observeSpawn),
        )
        const plugins = yield* Plugin.Service
        yield* plugins.init()

        yield* Effect.gen(function* () {
          const call = yield* tool
            .execute(
              {
                command: `set -e
printf 'first stdout\\n'
read -r release <release.fifo
[[ $release == go ]]
printf 'final stdout\\n'
printf 'final stderr\\n' >&2
exit 0`,
              },
              {
                sessionID: SessionID.make("ses_test"),
                messageID: MessageID.make("msg_test"),
                agent: "build",
                abort: abort.signal,
                messages: [],
                ask: () => Effect.void,
                metadata: ({ metadata }) => {
                  const output = metadata?.output
                  if (typeof output !== "string" || !output) return Effect.void
                  return Deferred.succeed(previewStarted, output).pipe(
                    Effect.flatMap((first) => (first ? Deferred.await(releasePreview) : Effect.void)),
                  )
                },
              },
            )
            .pipe(Effect.forkScoped({ startImmediately: true }))

          const first = yield* awaitWithTimeout(
            Effect.raceFirst(
              Deferred.await(previewStarted),
              Fiber.join(call).pipe(Effect.andThen(Effect.die(new Error("Bash returned before producing a preview")))),
            ),
            "first output preview did not start",
          )
          expect(first).toBe("first stdout\n")
          yield* Effect.promise(() => gate.write("go\n"))
          const exitCode = Deferred.await(child).pipe(Effect.flatMap((handle) => handle.exitCode))
          expect(yield* awaitWithTimeout(exitCode, "Bash did not exit after the release")).toBe(ExitCode(0))

          const result = yield* awaitWithTimeout(
            Fiber.join(call),
            "Bash did not return with its output preview blocked",
          )
          expect(result.metadata.exit).toBe(0)
          expect(result.metadata.truncated).toBe(false)
          expect(result.output.trimEnd().split("\n").sort()).toEqual(["final stderr", "final stdout", "first stdout"])
        }).pipe(
          Effect.ensuring(
            Deferred.succeed(releasePreview, undefined).pipe(Effect.andThen(Effect.sync(() => abort.abort()))),
          ),
        )
      }),
    { config: { shell: "/bin/bash" } },
  )

  function stdoutCutoff(trigger: "abort" | "registry") {
    return () =>
      Effect.gen(function* () {
        const instance = yield* TestInstance
        const fifo = path.join(instance.directory, "release.fifo")
        expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0)
        const gate = yield* Effect.acquireRelease(
          Effect.promise(() => open(fifo, constants.O_RDWR | constants.O_NONBLOCK)),
          (handle) => Effect.promise(() => handle.close()),
        )
        const first = yield* Deferred.make<void>()
        const outputHeld = yield* Deferred.make<void>()
        const releaseOutput = yield* Deferred.make<void>()
        const cleanupStarted = yield* Deferred.make<void>()
        const child = yield* Deferred.make<ChildProcessHandle>()
        const clock = yield* TestClock.make()
        const abort = new AbortController()
        const queued = "queued stdout"
        const spawner = yield* ChildProcessSpawner
        const gated = makeSpawner((command) =>
          spawner.spawn(command).pipe(
            Effect.tap((handle) => Deferred.succeed(child, handle)),
            Effect.map((handle) =>
              makeHandle({
                ...handle,
                kill:
                  trigger === "registry"
                    ? (options) =>
                        Deferred.succeed(cleanupStarted, undefined).pipe(
                          Effect.andThen(Deferred.await(releaseOutput)),
                          Effect.andThen(handle.kill(options)),
                        )
                    : handle.kill,
                all: handle.all.pipe(
                  Stream.mapEffect((chunk) =>
                    Deferred.isDone(first).pipe(
                      Effect.flatMap((seen) =>
                        seen
                          ? Deferred.succeed(outputHeld, undefined).pipe(Effect.andThen(Deferred.await(releaseOutput)))
                          : Effect.void,
                      ),
                      Effect.as(chunk),
                    ),
                  ),
                ),
              }),
            ),
          ),
        )
        const tool = yield* ShellTool.pipe(
          Effect.flatMap((info) => info.init()),
          Effect.provideService(ChildProcessSpawner, gated),
        )
        const plugins = yield* Plugin.Service
        yield* plugins.init()

        const pidFile = path.join(instance.directory, "holder.pid")
        const readOwnedFile = (file: string) =>
          readFile(file, "utf8").catch((error: unknown) => {
            if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ESRCH"))
              return undefined
            throw error
          })
        let holderPid: number | undefined
        yield* Effect.gen(function* () {
          const call = yield* tool
            .execute(
              {
                command: String.raw`set -e
trap 'exit 0' TERM
printf 'first stdout\n'
read -r -t 15 release <release.fifo
[[ $release == go ]]
printf '%s\n' '${queued}'
setsid /bin/bash -c 'exec 3<>release.fifo; printf "%s\n" "$$" >holder.pid; read -r -t 15 -u 3' &
wait "$!"`,
              },
              {
                sessionID: SessionID.make("ses_test"),
                messageID: MessageID.make("msg_test"),
                agent: "build",
                abort: abort.signal,
                messages: [],
                ask: () => Effect.void,
                metadata: ({ metadata }) =>
                  metadata?.output === "first stdout\n"
                    ? Deferred.succeed(first, undefined).pipe(Effect.asVoid)
                    : Effect.void,
              },
            )
            .pipe(Effect.provideService(Clock.Clock, clock), Effect.forkScoped({ startImmediately: true }))

          const handle = yield* Effect.raceFirst(
            Deferred.await(child),
            Fiber.join(call).pipe(Effect.andThen(Effect.die(new Error("Bash returned before spawning")))),
          )
          yield* awaitWithTimeout(Deferred.await(first), "Bash did not deliver its initial stdout")
          yield* Effect.promise(() => gate.write("go\n"))
          yield* awaitWithTimeout(Deferred.await(outputHeld), "the reader did not hold the queued stdout")
          const holder = yield* pollWithTimeout(
            Effect.promise(async () => {
              const pid = Number(await readOwnedFile(pidFile))
              if (Number.isSafeInteger(pid) && pid > 0) return pid
            }),
            "the escaped stdout holder did not start",
            "2 seconds",
          )
          const stdout = `/proc/${holder}/fd/1`
          holderPid = holder
          const inherited = yield* Effect.promise(() => readlink(stdout))
          expect(inherited).toMatch(/^(pipe|socket):/)

          if (trigger === "abort") {
            yield* Effect.sync(() => abort.abort())
            expect(yield* awaitWithTimeout(handle.exitCode, "Bash did not handle SIGTERM")).toBe(ExitCode(0))
            yield* clock.adjust("4 seconds")
          } else {
            const jobs = yield* BackgroundJob.Service
            const [job] = yield* jobs.list()
            if (!job) throw new Error("foreground Bash was not registered")
            expect(job.status).toBe("running")
            yield* jobs.cancel(job.id).pipe(Effect.forkScoped({ startImmediately: true }))
            yield* awaitWithTimeout(Deferred.await(cleanupStarted), "registry cancellation did not start cleanup")
            const receipt = yield* awaitWithTimeout(jobs.wait({ id: job.id }), "registry did not publish cancellation")
            expect(receipt.info?.status).toBe("cancelled")
          }
          const result = yield* awaitWithTimeout(
            Fiber.join(call),
            `${trigger} cancellation did not return with stdout still held open`,
          )
          expect(yield* Effect.promise(() => readlink(stdout))).toBe(inherited)
          expect(result.output).toContain("first stdout\n")
          if (result.metadata.truncated !== true) {
            expect(result.output, `truncated=${result.metadata.truncated}`).toContain(`${queued}\n`)
          }
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              abort.abort()
              yield* Effect.promise(() => gate.write("stop\n")).pipe(
                Effect.ensuring(Deferred.succeed(releaseOutput, undefined)),
              )
              const holder = holderPid ?? Number(yield* Effect.promise(() => readOwnedFile(pidFile)))
              if (Number.isSafeInteger(holder) && holder > 0) {
                yield* pollWithTimeout(
                  Effect.promise(async () => {
                    const stat = await readOwnedFile(`/proc/${holder}/stat`)
                    if (!stat || /^([XZ]) /.test(stat.slice(stat.lastIndexOf(")") + 2))) return true
                  }),
                  "the escaped stdout holder did not exit after release",
                  "1 second",
                ).pipe(Effect.orDie)
              }
            }),
          ),
        )
      })
  }

  const linuxInstance = process.platform === "linux" ? it.instance : it.instance.skip
  linuxInstance(
    "reports incomplete output when abort forces a Bash stdout cutoff",
    stdoutCutoff("abort"),
    { config: { shell: "/bin/bash" } },
  )
  linuxInstance(
    "reports incomplete Bash stdout when the registry cancels before cleanup",
    stdoutCutoff("registry"),
    { config: { shell: "/bin/bash" } },
  )
})
