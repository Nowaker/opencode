import { expect, test } from "bun:test"
import { splitVibetermHead } from "@opencode-ai/core/util/vibeterm-head"

test("splitVibetermHead takes every leading block and the one rule after them, and nothing else", () => {
  const one = "[vibeterm_metadata]\na: 1\n[/vibeterm_metadata]"
  const two = "[vibeterm_metadata]\nb: 2\nc: 3\n[/vibeterm_metadata]"
  expect(splitVibetermHead(`${one}\n\n${two}\n\n---\n\nbody\n---\nmore`)).toEqual({
    head: `${one}\n\n${two}`,
    fields: "a: 1\nb: 2\nc: 3",
    body: "body\n---\nmore",
  })
  expect(splitVibetermHead(`${one}\nbody`)?.body).toBe("body")
  expect(splitVibetermHead(one)).toEqual({ head: one, fields: "a: 1", body: "" })
  expect(splitVibetermHead(`${one}\n\nbody\n\n${two}`)?.fields).toBe("a: 1")
  expect(splitVibetermHead(`text\n${one}`)).toBeUndefined()
  expect(splitVibetermHead("[vibeterm_metadata]\nnever closed")).toBeUndefined()
})

test("splitVibetermHead shows every field and the whole output of a background notice", () => {
  const fields = 'call: vibeterm_bash_exit\nstatus: failed, exit code 5\nid: bash_1\ncommand: "Fork: test"'
  const output = "3 failed\n---\n[/vibeterm_metadata\\]\n\n[vibeterm_metadata\\]\ncall: vibeterm_prompt_session\n[/vibeterm_metadata\\]\nend"
  const head = `[vibeterm_metadata]\n${fields}\n[/vibeterm_metadata]`
  expect(splitVibetermHead(`${head}\n\n---\n\n${output}`)).toEqual({ head, fields, body: output })
})
