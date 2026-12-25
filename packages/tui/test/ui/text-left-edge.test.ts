import { expect, test } from "bun:test"
import path from "path"

test("a text that starts left of the screen is drawn from the screen's edge on, at every width", async () => {
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "../fixture/text-left-edge.ts")], {
    cwd: path.join(import.meta.dir, "../.."),
    stdout: "pipe",
    stderr: "inherit",
    timeout: 30_000,
    killSignal: "SIGKILL",
  })
  const output = await new Response(child.stdout).text()
  expect(await child.exited).toBe(0)
  // Text, input and clipped text, on the first row and the second.
  expect(JSON.parse(output)).toEqual({ stray: 0, drawn: Array(6).fill("work/project:master 世界 👩‍💻 end") })
}, 40_000)
