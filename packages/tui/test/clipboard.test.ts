import { expect, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { copyCommand } from "../src/clipboard"
import { tmpdir } from "./fixture/fixture"

test("prefers Wayland clipboard when available", () => {
  expect(copyCommand("linux", true, (name) => name === "wl-copy")).toEqual(["wl-copy"])
})

test("uses osascript on macOS", () => {
  expect(copyCommand("darwin", false, (name) => name === "osascript")).toEqual(["osascript"])
})

test("falls back through X11 clipboard commands", () => {
  expect(copyCommand("linux", true, (name) => name === "xclip")).toEqual(["xclip", "-selection", "clipboard"])
  expect(copyCommand("linux", false, (name) => name === "xsel")).toEqual(["xsel", "--clipboard", "--input"])
})

test("returns undefined when native clipboard is unavailable", () => {
  expect(copyCommand("linux", false, () => false)).toBeUndefined()
})

// The stand-in is a shell script named xclip, the program Linux copies with. On macOS the text goes through no pipe.
test.skipIf(process.platform !== "linux")("a clipboard program that quits at once leaves the terminal's copy and raises nothing", async () => {
  await using tmp = await tmpdir()
  await writeFile(path.join(tmp.path, "xclip"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  // Whether a program is gone before its text is written varies, so it is tried often.
  const script = `
    import { write } from ${JSON.stringify(path.join(import.meta.dir, "../src/clipboard.ts"))}
    process.stdout.isTTY = true
    for (let copy = 0; copy < 100; copy++) await write("text " + copy)
  `
  const child = Bun.spawn([process.execPath, "-e", script], {
    cwd: path.join(import.meta.dir, ".."),
    env: { ...process.env, PATH: tmp.path, WAYLAND_DISPLAY: undefined, TMUX: undefined, STY: undefined },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ err, code }).toEqual({ err: "", code: 0 })
  const copied = Array.from({ length: 100 }, (_, copy) => `\x1b]52;c;${Buffer.from(`text ${copy}`).toString("base64")}\x07`)
  expect(out).toBe(copied.join(""))
})
