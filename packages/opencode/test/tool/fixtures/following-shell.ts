#!/usr/bin/env bun
// A shell that keeps a background command running without its opencode, as Vibeterm's does with a tmux pane, here with a
// plain detached process. It speaks the protocol of src/tool/shell/job-record.ts and nothing else.
import { spawn } from "node:child_process"
import { closeSync, existsSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"

const [mode, value, , skip] = process.argv.slice(2)
const dir = mode === "-c" ? process.env.OPENCODE_SHELL_JOB_DIR : value
// `: no-handle` stands for a shell that takes no part in this command.
if (!dir || (mode === "-c" && value!.startsWith(": no-handle"))) process.exit((await Bun.spawn(["/bin/sh", "-c", value!], { stdio: ["ignore", "inherit", "inherit"] }).exited) ?? 1)

const at = (name: string) => path.join(dir, name)
const put = (name: string, content: unknown) => {
  writeFileSync(at(`${name}.part`), JSON.stringify(content))
  renameSync(at(`${name}.part`), at(name))
}
const { OPENCODE_SHELL_JOB_DIR: _dir, ...env } = process.env

// A follower that dies of a signal before it listens for one.
if (mode === "--attach" && existsSync(at("deaf"))) await Bun.sleep(60_000)

// `: late` stands for a machine so busy that the command's start waits, here for a file beside its record.
if (mode === "-c" && value!.startsWith(": late")) while (!existsSync(at("late")) && existsSync(dir)) await Bun.sleep(20)

if (mode === "-c") {
  const out = openSync(at("out"), "w")
  const child = spawn("/bin/sh", ["-c", `( ${value}\n); echo $? > '${at("code")}'`], {
    detached: true,
    env,
    stdio: ["ignore", out, out],
  })
  closeSync(out)
  child.unref()
  writeFileSync(at("pid"), String(child.pid))
  put("handle.json", { version: 3, attach: [import.meta.path, "--attach", dir], stop: [import.meta.path, "--stop", dir] })
}

/** The command's exit code, once its line is whole. */
const code = () => {
  const text = existsSync(at("code")) ? readFileSync(at("code"), "utf8") : ""
  return text.endsWith("\n") ? Number(text) : undefined
}
const state = () => JSON.parse(readFileSync(at("job.json"), "utf8")).state as string
let ending = mode === "--stop" || (mode === "--attach" && state() === "stopping" && code() === undefined)
process.on("SIGTERM", () => {
  if (state() === "background") process.exit(0)
  ending = true
})
let sent = Number(skip ?? 0)
while (true) {
  const done = code()
  const bytes = readFileSync(at("out"))
  if (bytes.length > sent) {
    await Bun.write(Bun.stdout, bytes.subarray(sent))
    sent = bytes.length
  }
  if (done !== undefined) {
    put("result.json", { version: 3, kind: "exit", exitCode: done, endedAt: Date.now() })
    process.exit(done)
  }
  const pid = Number(readFileSync(at("pid"), "utf8"))
  // Something of it cannot be ended, so this says nothing about an end.
  if (ending && existsSync(at("stubborn"))) process.exit(1)
  // For a follower beside this process: the command does not end by itself.
  if (ending) writeFileSync(at("stop"), "")
  try {
    process.kill(-pid, ending ? "SIGKILL" : 0)
  } catch {
    if (code() !== undefined) continue
    // Whoever ended the command before wrote down how; the first word counts.
    if (existsSync(at("result.json"))) process.exit(130)
    const stopped = existsSync(at("stop"))
    put("result.json", { version: 3, ...(stopped ? { kind: "exit", signal: 9, stopped } : { kind: "lost" }), endedAt: Date.now() })
    process.exit(stopped ? 137 : 130)
  }
  await Bun.sleep(20)
}
