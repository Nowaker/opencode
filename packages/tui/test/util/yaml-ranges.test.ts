import { expect, test } from "bun:test"
import { messageSegments, yamlRanges } from "../../src/util/message-blocks"

const yaml = (text: string) => yamlRanges(text).map((range) => text.slice(range.start, range.end))

test.each([
  ["bleh: blah\nbli: blo"],
  ["Note: this is fine. Really.\nWarning: that is not."],
  ["AI-Session-ID: ses_1\nFull output: /tmp/a b\nexit code: 0"],
  ["options:\n  - a\n  - b\nname: x\n  nested: 1"],
  ["message.data: 1\n\"quoted key\": 2"],
  ["Główna gałąź: master\nwersja: 2"],
  ["- name: a\n  value: 1\n- name: b\n  value: 2"],
])("two lines of `key: value` or more are YAML: %j", (text) => {
  expect(yaml(text)).toEqual([text])
  expect(yaml(`Before it.\n\n${text}\n\nAfter it.`)).toEqual([text])
})

test.each([
  ["one: line"],
  ["one: line\n\ntwo: lines apart"],
  ["- Foo: bar\n- Baz: qux"],
  ["**Status:** done\n**Owner:** me"],
  ["I went to the shop and bought this: apples\nThen I went home and ate: pears"],
  ["https://example.com/a\nhttps://example.com/b"],
  ["10:30 start\n11:30 stop"],
  ["10: start\n11: stop"],
  ["```sh\na: 1\nb: 2\n```"],
  ["~~~\na: 1\nb: 2"],
])("other text is not: %j", (text) => {
  expect(yaml(text)).toEqual([])
})

test("messageSegments makes YAML a block without delimiters, and covers the text exactly", () => {
  const text = "Look:\n\na: 1\nb: 2\n\n[x]\nc: 3\nd: 4\n[/x]\ne: 5\nf: 6"
  const segments = messageSegments(text, [{ open: "[x]", close: "[/x]", format: "json" }], { yaml: true })
  expect(segments.map((segment) => text.slice(segment.start, segment.end)).join("")).toBe(text)
  expect(
    segments.flatMap((segment) =>
      segment.kind === "block" ? [[segment.format, text.slice(segment.body.start, segment.body.end)]] : [],
    ),
  ).toEqual([
    ["yaml", "a: 1\nb: 2"],
    ["json", "c: 3\nd: 4\n"],
    ["yaml", "e: 5\nf: 6"],
  ])
})
