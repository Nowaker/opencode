import { expect, test } from "bun:test"
import type { Part } from "@opencode-ai/sdk/v2"
import { createComputed, createRoot, createSignal } from "solid-js"
import { backgroundEnds, createBackgroundEnds } from "../../../src/routes/session/background-ends"
import { bashExit, delivered } from "../../fixture/bash-exit"

const cancel = (output: string) =>
  ({ type: "tool", tool: "background_cancel", state: { status: "completed", input: {}, output, title: "", metadata: {}, time: { start: 1, end: 2 } } }) as unknown as Part
const said = (part: Part) => ({ role: "user", part })
const did = (part: Part) => ({ role: "assistant", part })

const ends = (parts: { role: string; part: Part }[]) =>
  Object.fromEntries(backgroundEnds(parts.map(({ role }, index) => ({ id: String(index), role })), (id) => [parts[Number(id)].part]))

test("an exit notice Vibeterm delivered names its command and how it ended", () => {
  expect(ends([
    said(delivered(bashExit({ id: "bash_one", status: "completed", exitCode: 0 }))),
    said(delivered(bashExit({ id: "bash_two", status: "failed", exitCode: 3 }))),
    said(delivered(bashExit({ id: "bash_three", status: "cancelled" }))),
    said(delivered(bashExit({ id: "bash_four", status: "timeout" }))),
    said(delivered(bashExit({ id: "bash_five", status: "failed" }))),
  ])).toEqual({
    bash_one: "completed with exit code 0",
    bash_two: "failed with exit code 3",
    bash_three: "stopped",
    bash_four: "stopped at its time limit",
    bash_five: "failed",
  })
})

test("a notice in the short form says it in its head", () => {
  const short = (id: string, status: string, call?: string) => said(delivered("3 failed", call, { status, id, command: "make" }))
  expect(ends([
    short("bash_one", "completed"),
    short("bash_two", "failed, exit code 5"),
    short("bash_three", "cancelled"),
    short("bash_four", "timed out and was stopped"),
    short("bash_five", "running, these lines matched", "vibeterm_bash_lines"),
    short("bash_six", "stopped by a signal", "vibeterm_bash_stopped"),
    said(delivered(bashExit({ id: "bash_seven", status: "completed" }), undefined, { status: "completed", id: "bash_eight" })),
  ])).toEqual({
    bash_one: "completed",
    bash_two: "failed with exit code 5",
    bash_three: "stopped",
    bash_four: "stopped at its time limit",
    bash_eight: "completed",
  })
})

test("a notice without its own record ends nothing", () => {
  const { metadata: _, ...unbound } = delivered(bashExit({ id: "bash_one", status: "completed", exitCode: 0 }))
  expect(ends([said(unbound as Part)])).toEqual({})
  // Nor does a delivery of another kind that quotes one, or a record left over from another text.
  expect(ends([said(delivered(bashExit({ id: "bash_one", status: "completed" }), "vibeterm_prompt_session"))])).toEqual({})
  const edited = delivered(bashExit({ id: "bash_one", status: "completed" }))
  expect(ends([said({ ...edited, text: edited.text.replace("bash_one", "bash_two") })])).toEqual({})
})

test("a notice speaks only of its own command, whatever that command and its output say", () => {
  const other = bashExit({ id: "bash_other", status: "completed", exitCode: 0 })
  expect(ends([
    said(delivered(bashExit({ id: "bash_one", status: "completed", exitCode: 0, output: other }))),
    said(delivered(bashExit({ id: "bash_two", status: "failed", exitCode: 1, command: `echo '${other}'` }))),
  ])).toEqual({ bash_one: "completed with exit code 0", bash_two: "failed with exit code 1" })
})

test("a notice of matching lines ends nothing", () => {
  const lines = "<system-reminder>\n[BASH COMMAND OUTPUT]\nNote.\n<task-notification>\n<task-id>bash_one</task-id>\n<matching-output>\n> ready\n</matching-output>"
  expect(ends([said(delivered(lines))])).toEqual({})
})

test("the agent's own stop ends the command it names, not one its command text names", () => {
  expect(ends([
    did(cancel("Background command stopped\n\nCommand ID: bash_one\nCommand: tail -f bash_other.log\n\nCommand ID: bash_other\nOutput file: /tmp/x")),
    did(cancel("Stopped 1 monitor(s): `mon_1`\n\nStopped 2 background command(s): `bash_two`, `bash_three`\n\nCancelled 1 background task(s):\n\n| `bg_1` | look at bash_other | running |")),
    did(cancel("[ERROR] OpenCode did not confirm stopping bash_four.")),
  ])).toEqual({ bash_one: "stopped by the agent", bash_two: "stopped by the agent", bash_three: "stopped by the agent" })
})

test("nothing is read while no command went to the background, and a row hears only of its own", () => {
  createRoot((dispose) => {
    const reads = { count: 0 }
    const [messages, setMessages] = createSignal<{ id: string; role: string }[]>([{ id: "first", role: "user" }])
    const parts: Record<string, Part[]> = {
      one: [delivered(bashExit({ id: "bash_one", status: "completed", exitCode: 0 }))],
      two: [delivered(bashExit({ id: "bash_two", status: "completed", exitCode: 0 }))],
    }
    const add = (id: string) => setMessages((list) => [...list, { id, role: "user" }])
    const endOf = createBackgroundEnds(messages, (id) => {
      reads.count++
      return parts[id] ?? []
    })
    for (const id of ["a", "b", "c"]) add(id)
    expect(reads.count).toBe(0)

    const one = endOf("bash_one")
    const two = endOf("bash_two")
    // The second row asks the same reading.
    expect([one(), two(), reads.count]).toEqual([undefined, undefined, messages().length])
    const heard = { one: 0, two: 0 }
    createComputed(() => (one(), heard.one++))
    createComputed(() => (two(), heard.two++))
    add("one")
    expect([one(), heard]).toEqual(["completed with exit code 0", { one: 2, two: 1 }])
    add("d")
    add("two")
    expect([two(), heard]).toEqual(["completed with exit code 0", { one: 2, two: 2 }])
    dispose()
  })
})
