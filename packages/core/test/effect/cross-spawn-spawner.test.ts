import { describe, expect } from "bun:test"
import { readFileSync } from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Deferred, Effect, Exit, Fiber, Option, Scope, Stream } from "effect"
import type * as PlatformError from "effect/PlatformError"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { testEffect } from "../lib/effect"

const live = LayerNode.compile(CrossSpawnSpawner.node)
const fx = testEffect(live)

function js(code: string, opts?: ChildProcess.CommandOptions) {
  return ChildProcess.make("node", ["-e", code], opts)
}

function decodeByteStream(stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) {
  return Stream.runCollect(stream).pipe(
    Effect.map((chunks) => {
      const total = chunks.reduce((acc, x) => acc + x.length, 0)
      const out = new Uint8Array(total)
      let off = 0
      for (const chunk of chunks) {
        out.set(chunk, off)
        off += chunk.length
      }
      return new TextDecoder("utf-8").decode(out).trim()
    }),
  )
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function tmpdir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-core-test-"))
  return {
    path: dir,
    async [Symbol.asyncDispose]() {
      await fs.rm(dir, { recursive: true, force: true })
    },
  }
}

async function gone(pid: number, timeout = 5_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (!alive(pid)) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return !alive(pid)
}

describe("cross-spawn spawner", () => {
  describe("basic spawning", () => {
    fx.effect(
      "captures stdout",
      Effect.gen(function* () {
        const out = yield* ChildProcessSpawner.ChildProcessSpawner.use((svc) =>
          svc.string(ChildProcess.make(process.execPath, ["-e", 'process.stdout.write("ok")'])),
        )
        expect(out).toBe("ok")
      }),
    )

    fx.effect(
      "captures multiple lines",
      Effect.gen(function* () {
        const handle = yield* js('console.log("line1"); console.log("line2"); console.log("line3")')
        const out = yield* decodeByteStream(handle.stdout)
        expect(out).toBe("line1\nline2\nline3")
      }),
    )

    fx.effect(
      "returns exit code",
      Effect.gen(function* () {
        const handle = yield* js("process.exit(0)")
        const code = yield* handle.exitCode
        expect(code).toBe(ChildProcessSpawner.ExitCode(0))
      }),
    )

    fx.effect(
      "returns non-zero exit code",
      Effect.gen(function* () {
        const handle = yield* js("process.exit(42)")
        const code = yield* handle.exitCode
        expect(code).toBe(ChildProcessSpawner.ExitCode(42))
      }),
    )
  })

  describe("cwd option", () => {
    fx.effect(
      "uses cwd when spawning commands",
      Effect.gen(function* () {
        const tmp = yield* Effect.acquireRelease(
          Effect.promise(() => tmpdir()),
          (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
        )
        const out = yield* ChildProcessSpawner.ChildProcessSpawner.use((svc) =>
          svc.string(
            ChildProcess.make(process.execPath, ["-e", "process.stdout.write(process.cwd())"], { cwd: tmp.path }),
          ),
        )
        expect(yield* Effect.promise(() => fs.realpath(out))).toBe(yield* Effect.promise(() => fs.realpath(tmp.path)))
      }),
    )

    fx.effect(
      "fails for invalid cwd",
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          ChildProcessSpawner.ChildProcessSpawner.use((svc) =>
            svc.spawn(ChildProcess.make("echo", ["test"], { cwd: "/nonexistent/directory/path" })),
          ),
        )
        expect(Exit.isFailure(exit)).toBe(true)
      }),
    )
  })

  describe("env option", () => {
    fx.effect(
      "passes environment variables with extendEnv",
      Effect.gen(function* () {
        const handle = yield* js('process.stdout.write(process.env.TEST_VAR ?? "")', {
          env: { TEST_VAR: "test_value" },
          extendEnv: true,
        })
        const out = yield* decodeByteStream(handle.stdout)
        expect(out).toBe("test_value")
      }),
    )

    fx.effect(
      "passes multiple environment variables",
      Effect.gen(function* () {
        const handle = yield* js(
          "process.stdout.write(`${process.env.VAR1}-${process.env.VAR2}-${process.env.VAR3}`)",
          {
            env: { VAR1: "one", VAR2: "two", VAR3: "three" },
            extendEnv: true,
          },
        )
        const out = yield* decodeByteStream(handle.stdout)
        expect(out).toBe("one-two-three")
      }),
    )
  })

  describe("stderr", () => {
    fx.effect(
      "captures stderr output",
      Effect.gen(function* () {
        const handle = yield* js('process.stderr.write("error message")')
        const err = yield* decodeByteStream(handle.stderr)
        expect(err).toBe("error message")
      }),
    )

    fx.effect(
      "captures both stdout and stderr",
      Effect.gen(function* () {
        const handle = yield* js(
          [
            "let pending = 2",
            "const done = () => {",
            "  pending -= 1",
            "  if (pending === 0) setTimeout(() => process.exit(0), 0)",
            "}",
            'process.stdout.write("stdout\\n", done)',
            'process.stderr.write("stderr\\n", done)',
          ].join("\n"),
        )
        const [stdout, stderr] = yield* Effect.all([decodeByteStream(handle.stdout), decodeByteStream(handle.stderr)], {
          concurrency: 2,
        })
        expect(stdout).toBe("stdout")
        expect(stderr).toBe("stderr")
      }),
    )
  })

  describe("combined output (all)", () => {
    fx.effect(
      "captures stdout via .all when no stderr",
      Effect.gen(function* () {
        const handle = yield* ChildProcess.make("echo", ["hello from stdout"])
        const all = yield* decodeByteStream(handle.all)
        expect(all).toBe("hello from stdout")
      }),
    )

    fx.effect(
      "captures stderr via .all when no stdout",
      Effect.gen(function* () {
        const handle = yield* js('process.stderr.write("hello from stderr")')
        const all = yield* decodeByteStream(handle.all)
        expect(all).toBe("hello from stderr")
      }),
    )
  })

  describe("output read after the process exits", () => {
    // Waiting for the exit before reading is the latest a reader can attach, which is where a reader that is forked
    // after the spawn can land: the child has exited and Node has already flushed whatever nobody was reading.
    fx.effect(
      "keeps stdout, stderr and all for a reader that attaches after the exit",
      Effect.gen(function* () {
        for (let run = 0; run < 20; run++) {
          const outputs = yield* Effect.scoped(
            Effect.gen(function* () {
              const handle = yield* ChildProcess.make("sh", ["-c", "echo out; echo err >&2"])
              expect(yield* handle.exitCode).toBe(ChildProcessSpawner.ExitCode(0))
              return yield* Effect.all([decodeByteStream(handle.stdout), decodeByteStream(handle.stderr)])
            }),
          )
          expect(outputs).toEqual(["out", "err"])
          const drained = yield* Effect.scoped(
            Effect.gen(function* () {
              const handle = yield* ChildProcess.make("echo", ["all"])
              yield* handle.exitCode
              const output = yield* decodeByteStream(handle.all)
              return { handle, output }
            }),
          )
          expect(drained.output).toBe("all")
          expect(CrossSpawnSpawner.wasOutputCut(drained.handle)).toBe(false)
        }
      }),
    )

    fx.effect(
      "output nobody reads does not hold up the exit",
      Effect.gen(function* () {
        const out = yield* ChildProcessSpawner.ChildProcessSpawner.use((svc) =>
          svc.string(js('process.stderr.write("e".repeat(64 * 1024)); process.stdout.write("done")')),
        )
        expect(out).toBe("done")
      }),
    )
  })

  describe("stdin", () => {
    fx.effect(
      "allows providing standard input to a command",
      Effect.gen(function* () {
        const input = "a b c"
        const stdin = Stream.make(Buffer.from(input, "utf-8"))
        const handle = yield* js(
          'process.stdin.setEncoding("utf8"); let out = ""; process.stdin.on("data", (chunk) => out += chunk); process.stdin.on("end", () => process.stdout.write(out))',
          { stdin },
        )
        const out = yield* decodeByteStream(handle.stdout)
        yield* handle.exitCode
        expect(out).toBe("a b c")
      }),
    )

    fx.effect(
      "input the command closed its stdin against is not an uncaught error",
      Effect.gen(function* () {
        if (process.platform === "win32") return

        const uncaught: unknown[] = []
        const record = (err: unknown) => uncaught.push(err)
        process.on("uncaughtException", record)
        yield* Effect.addFinalizer(() => Effect.sync(() => process.off("uncaughtException", record)))
        const closed = yield* Deferred.make<void>()
        const stdin = Stream.fromEffect(Deferred.await(closed).pipe(Effect.as(Buffer.from("unread input\n"))))
        const handle = yield* ChildProcess.make("sh", ["-c", "exec 0<&-; echo closed; exec sleep 30"], { stdin })
        expect(yield* decodeByteStream(handle.stdout.pipe(Stream.take(1)))).toBe("closed")
        yield* Deferred.succeed(closed, undefined)
        for (let turn = 0; turn < 20; turn++) yield* Effect.promise(() => new Promise((done) => setImmediate(done)))
        yield* handle.kill()
        expect(uncaught).toEqual([])
      }),
    )
  })

  describe("process control", () => {
    fx.effect(
      "kills a running process",
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          Effect.gen(function* () {
            const handle = yield* js("setTimeout(() => {}, 10_000)")
            yield* handle.kill()
            return yield* handle.exitCode
          }),
        )
        expect(Exit.isFailure(exit) ? true : exit.value !== ChildProcessSpawner.ExitCode(0)).toBe(true)
      }),
    )

    fx.effect(
      "kills a child when scope exits",
      Effect.gen(function* () {
        const pid = yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* js("setInterval(() => {}, 10_000)")
            return Number(handle.pid)
          }),
        )
        const done = yield* Effect.promise(() => gone(pid))
        expect(done).toBe(true)
      }),
    )

    fx.effect(
      "forceKillAfter escalates for stubborn processes",
      Effect.gen(function* () {
        if (process.platform === "win32") return

        const started = Date.now()
        const exit = yield* Effect.exit(
          Effect.gen(function* () {
            const handle = yield* js('process.on("SIGTERM", () => {}); setInterval(() => {}, 10_000)')
            yield* handle.kill({ forceKillAfter: 100 })
            return yield* handle.exitCode
          }),
        )

        expect(Date.now() - started).toBeLessThan(1_000)
        expect(Exit.isFailure(exit) ? true : exit.value !== ChildProcessSpawner.ExitCode(0)).toBe(true)
      }),
    )

    // /proc distinguishes a live pipe holder from one the kernel is already tearing down.
    const linuxOnly = process.platform === "linux" ? fx.live : fx.live.skip
    linuxOnly(
      "forceKillAfter kills the inherited stdout holder before returning with native exit enabled",
      Effect.gen(function* () {
        const script = String.raw`trap 'exit 42' TERM; sh -c 'trap "" TERM; printf "%s\n" "$$" >&2; exec sleep 60' & wait`
        const handle = yield* ChildProcess.make("sh", ["-c", script], { detached: true }).pipe(
          Effect.provideService(CrossSpawnSpawner.ExitBeforeStdioClose, Effect.succeed(true)),
        )
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            try {
              process.kill(-handle.pid, "SIGKILL")
            } catch (error) {
              if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
            }
          }),
        )

        // Read readiness from stderr so stopping that reader does not close the held stdout pipe.
        const ready = yield* handle.stderr.pipe(Stream.decodeText, Stream.splitLines, Stream.runHead)
        const holder = Number(Option.getOrThrow(ready))
        expect(Number.isSafeInteger(holder) && holder > 0).toBe(true)
        const holderStatus = () => {
          try {
            const stat = readFileSync(`/proc/${holder}/stat`, "utf8")
            const [state, , group, , , , flags] = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
            // Linux closes the FDs before it publishes the final zombie state.
            const exiting = (Number(flags) & 0x4) !== 0 // PF_EXITING
            return { state, group, exiting }
          } catch (error) {
            if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ESRCH")) return
            throw error
          }
        }
        expect(holderStatus()?.group).toBe(String(handle.pid))

        yield* handle.kill({ forceKillAfter: 100 })
        const statusAtReturn = holderStatus()
        expect(yield* handle.exitCode).toBe(ChildProcessSpawner.ExitCode(42))
        expect(
          statusAtReturn === undefined || statusAtReturn.exiting || statusAtReturn.state === "Z" || statusAtReturn.state === "X",
          `stdout holder ${holder} is still alive (state ${statusAtReturn?.state}) when kill returns`,
        ).toBe(true)
      }).pipe(Effect.timeout("4 seconds")),
    )

    for (const action of ["explicit kill", "scope release"]) {
      linuxOnly(
        `${action} closes inherited stdout even while a setsid holder lives`,
        Effect.gen(function* () {
          const tmp = yield* Effect.acquireRelease(
            Effect.promise(() => tmpdir()),
            (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
          )
          const scope = yield* Scope.make()
          yield* Effect.addFinalizer((exit) => Scope.close(scope, exit))
          const script = String.raw`
            trap '' TERM
            sleep 60 & helper=$!
            setsid sh -c 'printf "%s %s\n" "$$" "$1" >holder.tmp; mv holder.tmp holder.pid; exec sleep 60' sh "$helper" &
            exit 42
          `
          const handle = yield* ChildProcess.make("sh", ["-c", script], {
            cwd: tmp.path,
            detached: true,
            forceKillAfter: 100,
          }).pipe(Scope.provide(scope))
          const ready = yield* Effect.gen(function* () {
            while (true) {
              const text = yield* Effect.promise(() =>
                fs.readFile(path.join(tmp.path, "holder.pid"), "utf8").catch((error: unknown) => {
                  if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
                  throw error
                }),
              )
              if (text !== undefined) return text
              yield* Effect.sleep("10 millis")
            }
          })
          const [holder, helper] = ready.split(" ").map(Number)
          if (!Number.isSafeInteger(holder) || holder <= 0 || !Number.isSafeInteger(helper) || helper <= 0)
            throw new Error("Expected two owned process IDs from the shell fixture")

          yield* Effect.gen(function* () {
            while (yield* handle.isRunning) yield* Effect.sleep("10 millis")
            const group = (pid: number) => {
              const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
              return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2])
            }
            expect(group(holder)).toBe(holder)
            expect(group(helper)).toBe(Number(handle.pid))
            const stdout = `/proc/${holder}/fd/1`
            const inherited = yield* Effect.promise(() => fs.readlink(stdout))
            expect(inherited).toMatch(/^(pipe|socket):/)
            expect(CrossSpawnSpawner.wasOutputCut(handle)).toBe(false)

            // Time out the join, not the scope finalizer: teardown must be able to unblock it on failure.
            const cancel = yield* (action === "explicit kill"
              ? handle.kill({ forceKillAfter: 100 })
              : Scope.close(scope, Exit.void)
            ).pipe(Effect.forkScoped)
            const result = yield* Fiber.join(cancel).pipe(Effect.timeoutOption("2 seconds"))
            expect(yield* Effect.promise(() => fs.readlink(stdout))).toBe(inherited)
            expect(result._tag, `${action} timed out while the escaped stdout holder was still alive`).toBe("Some")
            expect(CrossSpawnSpawner.wasOutputCut(handle)).toBe(true)
            expect(yield* handle.exitCode.pipe(Effect.timeout("1 second"))).toBe(ChildProcessSpawner.ExitCode(42))
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                for (const pid of [holder, helper]) {
                  try {
                    process.kill(pid, "SIGKILL")
                  } catch (error) {
                    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
                  }
                }
              }),
            ),
          )
        }).pipe(Effect.timeout("4 seconds")),
      )
    }

    linuxOnly(
      "closes unread stdout and stderr on scope exit after native exit",
      Effect.gen(function* () {
        const tmp = yield* Effect.acquireRelease(
          Effect.promise(() => tmpdir()),
          (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
        )
        const outer = yield* Effect.scope
        const receipt = (name: string) =>
          Effect.gen(function* () {
            const file = path.join(tmp.path, name)
            while (true) {
              const result = yield* Effect.promise(() =>
                fs.readFile(file, "utf8").catch((error: unknown) => {
                  if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
                  throw error
                }),
              )
              if (result !== undefined) return result
              yield* Effect.sleep("10 millis")
            }
          })
        const writer = `
          const fs = require("node:fs")
          const dir = process.argv[1]
          const report = (name) => {
            const result = [1, 2].map((fd) => {
              try { fs.writeSync(fd, "x"); return "open" } catch (err) { return err.code }
            })
            fs.writeFileSync(dir + "/pending", result.join(" "))
            fs.renameSync(dir + "/pending", dir + "/" + name)
          }
          report("ready")
          const timer = setInterval(() => {
            if (!fs.existsSync(dir + "/probe")) return
            clearInterval(timer)
            report("result")
          }, 10)
        `
        const handle = yield* Effect.gen(function* () {
          const cmd = ChildProcess.make("sh", ["-c", 'node -e "$1" "$2" & exit 0', "sh", writer, tmp.path])
          const handle = yield* cmd.pipe(
            Effect.provideService(CrossSpawnSpawner.ExitBeforeStdioClose, Effect.succeed(true)),
          )
          yield* Scope.addFinalizer(
            outer,
            Effect.sync(() => {
              try {
                process.kill(-handle.pid, "SIGKILL")
              } catch (error) {
                if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
              }
            }),
          )
          expect(yield* handle.exitCode).toBe(ChildProcessSpawner.ExitCode(0))
          expect(yield* receipt("ready")).toBe("open open")
          expect(CrossSpawnSpawner.wasOutputCut(handle)).toBe(false)
          return handle
        }).pipe(Effect.scoped)
        yield* Effect.promise(() => fs.writeFile(path.join(tmp.path, "probe"), ""))
        expect(yield* receipt("result")).toBe("EPIPE EPIPE")
        expect(CrossSpawnSpawner.wasOutputCut(handle)).toBe(true)
      }).pipe(Effect.timeout("4 seconds")),
    )

    fx.effect(
      "isRunning reflects process state",
      Effect.gen(function* () {
        const handle = yield* js('process.stdout.write("done")')
        yield* handle.exitCode
        const running = yield* handle.isRunning
        expect(running).toBe(false)
      }),
    )
  })

  describe("error handling", () => {
    fx.effect(
      "fails for invalid command",
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          Effect.gen(function* () {
            const handle = yield* ChildProcess.make("nonexistent-command-12345")
            return yield* handle.exitCode
          }),
        )
        expect(Exit.isFailure(exit) ? true : exit.value !== ChildProcessSpawner.ExitCode(0)).toBe(true)
      }),
    )
  })

  describe("pipeline", () => {
    fx.effect(
      "pipes stdout of one command to stdin of another",
      Effect.gen(function* () {
        const handle = yield* js('process.stdout.write("hello world")').pipe(
          ChildProcess.pipeTo(
            js(
              'process.stdin.setEncoding("utf8"); let out = ""; process.stdin.on("data", (chunk) => out += chunk); process.stdin.on("end", () => process.stdout.write(out.toUpperCase()))',
            ),
          ),
        )
        const out = yield* decodeByteStream(handle.stdout)
        yield* handle.exitCode
        expect(out).toBe("HELLO WORLD")
      }),
    )

    fx.effect(
      "three-stage pipeline",
      Effect.gen(function* () {
        const handle = yield* js('process.stdout.write("hello world")').pipe(
          ChildProcess.pipeTo(
            js(
              'process.stdin.setEncoding("utf8"); let out = ""; process.stdin.on("data", (chunk) => out += chunk); process.stdin.on("end", () => process.stdout.write(out.toUpperCase()))',
            ),
          ),
          ChildProcess.pipeTo(
            js(
              'process.stdin.setEncoding("utf8"); let out = ""; process.stdin.on("data", (chunk) => out += chunk); process.stdin.on("end", () => process.stdout.write(out.replaceAll(" ", "-")))',
            ),
          ),
        )
        const out = yield* decodeByteStream(handle.stdout)
        yield* handle.exitCode
        expect(out).toBe("HELLO-WORLD")
      }),
    )

    fx.effect(
      "pipes stderr with { from: 'stderr' }",
      Effect.gen(function* () {
        const handle = yield* js('process.stderr.write("error")').pipe(
          ChildProcess.pipeTo(
            js(
              'process.stdin.setEncoding("utf8"); let out = ""; process.stdin.on("data", (chunk) => out += chunk); process.stdin.on("end", () => process.stdout.write(out))',
            ),
            { from: "stderr" },
          ),
        )
        const out = yield* decodeByteStream(handle.stdout)
        yield* handle.exitCode
        expect(out).toBe("error")
      }),
    )

    fx.effect(
      "pipes combined output with { from: 'all' }",
      Effect.gen(function* () {
        const handle = yield* js('process.stdout.write("stdout\\n"); process.stderr.write("stderr\\n")').pipe(
          ChildProcess.pipeTo(
            js(
              'process.stdin.setEncoding("utf8"); let out = ""; process.stdin.on("data", (chunk) => out += chunk); process.stdin.on("end", () => process.stdout.write(out))',
            ),
            { from: "all" },
          ),
        )
        const out = yield* decodeByteStream(handle.stdout)
        yield* handle.exitCode
        expect(out).toContain("stdout")
        expect(out).toContain("stderr")
      }),
    )
  })

  describe("Windows-specific", () => {
    fx.effect(
      "uses shell routing on Windows",
      Effect.gen(function* () {
        if (process.platform !== "win32") return

        const out = yield* ChildProcessSpawner.ChildProcessSpawner.use((svc) =>
          svc.string(
            ChildProcess.make("set", ["OPENCODE_TEST_SHELL"], {
              shell: true,
              extendEnv: true,
              env: { OPENCODE_TEST_SHELL: "ok" },
            }),
          ),
        )
        expect(out).toContain("OPENCODE_TEST_SHELL=ok")
      }),
    )

    fx.effect(
      "runs cmd scripts with spaces on Windows without shell",
      Effect.gen(function* () {
        if (process.platform !== "win32") return

        const tmp = yield* Effect.acquireRelease(
          Effect.promise(() => tmpdir()),
          (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
        )
        const dir = path.join(tmp.path, "with space")
        const file = path.join(dir, "echo cmd.cmd")

        yield* Effect.promise(() => fs.mkdir(dir, { recursive: true }))
        yield* Effect.promise(() => fs.writeFile(file, "@echo off\r\nif %~1==--stdio exit /b 0\r\nexit /b 7\r\n"))

        const code = yield* ChildProcessSpawner.ChildProcessSpawner.use((svc) =>
          svc.exitCode(
            ChildProcess.make(file, ["--stdio"], {
              stdin: "pipe",
              stdout: "pipe",
              stderr: "pipe",
            }),
          ),
        )
        expect(code).toBe(ChildProcessSpawner.ExitCode(0))
      }),
    )
  })
})
