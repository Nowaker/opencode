import { expect, test } from "bun:test"
import type { Part } from "@opencode-ai/sdk/v2"
import { backgroundEnds } from "../../../src/routes/session/background-ends"

const text = (value: string) => ({ type: "text", text: value }) as Part
const cancel = (output: string) =>
  ({ type: "tool", tool: "background_cancel", state: { status: "completed", input: {}, output, title: "", metadata: {}, time: { start: 1, end: 2 } } }) as unknown as Part
const notice = (id: string, status: string, summary: string) =>
  `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<command>make</command>\n<summary>${summary}</summary>\n</task-notification>`
const head = "[vibeterm_metadata]\ncall: vibeterm_bash_exit\n[/vibeterm_metadata]\n\n"

const ends = (parts: { role: string; part: Part }[]) =>
  Object.fromEntries(backgroundEnds(parts.map(({ role }, index) => ({ id: String(index), role })), (id) => [parts[Number(id)].part]))

test("every exit notice names the command it is about", () => {
  expect(
    ends([
      {
        role: "user",
        part: text(
          head +
            notice("bash_one", "completed", "Background command completed with exit code 0 after 6m 47s") +
            "\n" +
            notice("bash_two", "cancelled", "Background command was stopped after 5s"),
        ),
      },
    ]),
  ).toEqual({ bash_one: "completed with exit code 0 after 6m 47s", bash_two: "stopped after 5s" })
})

test("matching lines, a failed stop and a notice quoted by a person end nothing", () => {
  expect(
    ends([
      { role: "user", part: text(`${head}<task-notification>\n<task-id>bash_one</task-id>\n<matching-output>\n> ready\n</matching-output>`) },
      { role: "assistant", part: cancel("[ERROR] OpenCode did not confirm stopping bash_one.") },
      { role: "user", part: text(notice("bash_one", "completed", "Background command completed after 1s")) },
    ]),
  ).toEqual({})
})

test("a stop by the agent ends the command without a notice", () => {
  expect(
    ends([
      { role: "assistant", part: cancel("Background command stopped\n\nCommand ID: bash_one\nCommand: make") },
      { role: "assistant", part: cancel("Stopped 2 background command(s): `bash_two`, `bash_three`") },
    ]),
  ).toEqual({ bash_one: "stopped by the agent", bash_two: "stopped by the agent", bash_three: "stopped by the agent" })
})
