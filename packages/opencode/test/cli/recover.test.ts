// Runs `opencode recover` the way the notice after an undo names it: as its own process, without a session.
import { expect } from "bun:test"
import { existsSync } from "fs"
import fs from "fs/promises"
import path from "path"
import { Global } from "@opencode-ai/core/global"
import { Effect } from "effect"
import { keepRemoved } from "../../src/snapshot/removed"
import { cliIt } from "../lib/cli-process"

cliIt.live(
  "recover lists the undos of a project and brings back all or some of their files",
  ({ opencode, home }) =>
    Effect.gen(function* () {
      const real = yield* Effect.promise(() => fs.realpath(home))
      const files = { "a.txt": "A", "docs/b c.txt": "B", "docs/deep/ü.txt": "U", "-dash": "DASH" }
      const undo = yield* Effect.promise(async () => {
        for (const [name, content] of Object.entries(files)) {
          await fs.mkdir(path.dirname(path.join(real, name)), { recursive: true })
          await fs.writeFile(path.join(real, name), content)
        }
        const copies = keepRemoved({ worktree: real, session: { id: "ses_1", title: "Tidy up" } })
        const saved = await copies.save(Object.keys(files))
        const changed = await copies.save(["a.txt"], "changed")
        await copies.finish(new Set([...saved.values(), ...changed.values()].map((copy) => copy.item)))
        for (const name of Object.keys(files)) await fs.rm(path.join(real, name))
        const from = path.join(Global.Path.data, "undo", copies.id)
        const to = path.join(home, ".local/share/opencode/undo", copies.id)
        await fs.cp(from, to, { recursive: true, preserveTimestamps: true })
        await fs.rm(from, { recursive: true })
        return copies.id
      })
      const run = (...args: string[]) => opencode.spawn(["recover", ...args])
      const at = (name: string) => path.join(real, name)

      const list = yield* run()
      opencode.expectExit(list, 0, "recover")
      expect(list.stdout.trim().split("\n")).toHaveLength(2)
      expect(list.stdout).toContain(undo)
      expect(list.stdout).toContain("4 files, 1 changed back  8 B  Tidy up")
      expect(list.stdout).toMatch(/All copies take 8 B, at most [\d.]+ [MG]B\.\n$/)
      expect((yield* run("--all")).stdout).toContain(real)
      expect((yield* run(undo, "--list")).stdout.trim().split("\n").toSorted()).toEqual(
        [...Object.keys(files), "a.txt  (changed back)"].toSorted(),
      )
      expect(existsSync(at("a.txt"))).toBe(false)

      // Nothing is restored when one of the names is wrong.
      const wrong = yield* run(undo, "a.txt", "nope.txt")
      expect(wrong.exitCode).toBe(1)
      expect(wrong.stderr).toContain(`${undo} has no file nope.txt`)
      expect(existsSync(at("a.txt"))).toBe(false)
      const missing = yield* run("u-0")
      expect(missing.exitCode).toBe(1)
      expect(missing.stderr).toContain("no undo u-0")
      const noID = yield* run("--to", "x")
      expect(noID.exitCode).toBe(1)
      expect(noID.stderr).toContain("missing required argument: id")

      const some = yield* run(undo, "docs")
      opencode.expectExit(some, 0, "recover docs")
      expect(some.stdout.trim().split("\n").toSorted()).toEqual([
        `restored  ${at("docs/b c.txt")}`,
        `restored  ${at("docs/deep/ü.txt")}`,
      ])
      expect(existsSync(at("a.txt"))).toBe(false)
      yield* Effect.promise(() => fs.writeFile(at("a.txt"), "THE USER'S"))
      const all = yield* run(undo)
      opencode.expectExit(all, 0, "recover all")
      expect(all.stdout.trim().split("\n").toSorted()).toEqual([
        `beside    ${at("a.recovered.txt")} (a.txt exists)`,
        `present   ${at("docs/b c.txt")}`,
        `present   ${at("docs/deep/ü.txt")}`,
        `restored  ${at("-dash")}`,
        `The undo also changed 1 file back. To put the newer versions beside them: opencode recover ${undo} --changed`,
      ].toSorted())
      expect(yield* Effect.promise(() => fs.readFile(at("a.txt"), "utf8"))).toBe("THE USER'S")

      yield* Effect.promise(() => fs.rm(at("docs"), { recursive: true }))
      yield* Effect.promise(() => fs.writeFile(at("docs"), "in the way"))
      const blocked = yield* run(undo, "docs/b c.txt")
      expect(blocked.exitCode).toBe(1)
      expect(blocked.stdout).toContain("failed    docs/b c.txt: docs is not a folder now")
      expect(blocked.stderr).toContain("1 of 1 files could not be brought back")
      const elsewhere = yield* run(undo, "docs/b c.txt", "--to", "other")
      opencode.expectExit(elsewhere, 0, "recover --to")
      expect(yield* Effect.promise(() => fs.readFile(at("other/docs/b c.txt"), "utf8"))).toBe("B")
    }),
  120_000,
)
