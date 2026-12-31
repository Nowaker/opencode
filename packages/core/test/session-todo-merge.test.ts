import { describe, expect, test } from "bun:test"
import { TodoMerge } from "@opencode-ai/core/session/todo-merge"

const item = (id: number, content: string, status = "pending", priority = "medium") => ({
  id,
  content,
  status,
  priority,
})
const list = [
  item(1, "Read the schema", "completed", "high"),
  item(2, "Write the migration", "in_progress", "high"),
  item(3, "Run the tests"),
]

describe("TodoMerge.merge", () => {
  test("changes only the fields that are sent, and leaves every other item alone", () => {
    const result = TodoMerge.merge(list, [
      { id: 2, status: "completed" },
      { id: 3, content: "Run the core tests", priority: "low" },
    ])
    expect(result.list).toEqual([
      list[0],
      item(2, "Write the migration", "completed", "high"),
      item(3, "Run the core tests", "pending", "low"),
    ])
    expect(result.changed.map((change) => change.after.id)).toEqual([2, 3])
    expect(result.added).toEqual([])
  })

  test("numbers an added item after the last one, and takes a free number the model chose", () => {
    const result = TodoMerge.merge(list, [
      { content: "Update the docs" },
      { id: 10, content: "Tell the reviewer", status: "in_progress", priority: "high" },
      { content: "Land it" },
    ])
    expect(result.added).toEqual([
      item(4, "Update the docs"),
      item(10, "Tell the reviewer", "in_progress", "high"),
      item(11, "Land it"),
    ])
  })

  test("never gives out a number again that an item had before", () => {
    const result = TodoMerge.merge(list, [{ content: "Land it" }, { id: 12, status: "completed" }], 71)
    expect(result.added).toEqual([item(72, "Land it")])
    expect(result.refused).toHaveLength(1)
    // Not as a number of the model's own either: it remembers an item that is gone.
    const own = TodoMerge.merge(
      list,
      [
        { id: 12, content: "Tell the reviewer" },
        { id: 73, content: "Land it" },
      ],
      71,
    )
    expect(own.added).toEqual([item(73, "Land it")])
    expect(own.refused).toHaveLength(1)
  })

  test("refuses a number no list gets to, and still adds the next item", () => {
    const result = TodoMerge.merge(list, [{ id: Number.MAX_SAFE_INTEGER, content: "Far" }, { content: "Next" }])
    expect(result.refused).toHaveLength(1)
    expect(result.added).toEqual([item(4, "Next")])
    // What the list itself has reached stays within reach.
    const high = [item(200_000, "Ahead")]
    expect(TodoMerge.merge(high, [{ id: 200_000, status: "completed" }]).changed).toHaveLength(1)
  })

  test("doesn't add a text to an item the call names by its number", () => {
    const result = TodoMerge.merge(list, [
      { id: 3, status: "completed" },
      { content: "Run the tests", status: "pending" },
    ])
    expect(result.list.slice(2)).toEqual([item(3, "Run the tests", "completed"), item(4, "Run the tests")])
  })

  test("finds each of two items with one text once", () => {
    const twice = [item(1, "Check the log"), item(2, "Check the log")]
    const result = TodoMerge.merge(twice, [
      { content: "Check the log", status: "pending" },
      { content: "Check the log", status: "completed" },
    ])
    expect(result.list).toEqual([twice[0], item(2, "Check the log", "completed")])
  })

  test("beside a numbered change, a text without a number is a new item unless an open one says the same", () => {
    const result = TodoMerge.merge(list, [
      { id: 2, status: "completed" },
      { content: "Read the schema", status: "pending" },
      { content: "Run the tests", status: "in_progress" },
    ])
    expect(result.added).toEqual([item(4, "Read the schema")])
    expect(result.changed.map((change) => change.after.id)).toEqual([2, 3])
  })

  test("takes the whole list without numbers, as older calls send it, and keeps what it leaves out", () => {
    const result = TodoMerge.merge(list, [
      { content: "Write the migration", status: "completed", priority: "high" },
      { content: "Run the tests", status: "in_progress", priority: "medium" },
      { content: "Update the docs", status: "pending", priority: "low" },
    ])
    expect(result.list).toEqual([
      list[0],
      item(2, "Write the migration", "completed", "high"),
      item(3, "Run the tests", "in_progress"),
      item(4, "Update the docs", "pending", "low"),
    ])
  })

  test("adds a finished item's text anew only when no status says that it goes on", () => {
    expect(TodoMerge.merge(list, [{ content: "Read the schema" }]).added).toEqual([item(4, "Read the schema")])
    expect(TodoMerge.merge(list, [{ content: "Read the schema", status: "pending" }]).list[0]).toEqual(
      item(1, "Read the schema", "pending", "high"),
    )
  })

  test("refuses a change to a number that isn't there and does the rest", () => {
    const result = TodoMerge.merge(list, [
      { id: 33, status: "completed" },
      { status: "completed" },
      { id: 0, content: "Zero" },
      { id: 3, status: "completed" },
    ])
    expect(result.refused).toHaveLength(3)
    expect(result.changed.map((change) => change.after.id)).toEqual([3])
    expect(result.added).toEqual([])
  })

  test("applies two changes to one item in their order, also to one the call has just added", () => {
    const result = TodoMerge.merge(list, [
      { id: 3, status: "in_progress" },
      { id: 3, status: "completed" },
      { content: "Land it" },
      { id: 4, priority: "high" },
    ])
    expect(result.list.slice(2)).toEqual([item(3, "Run the tests", "completed"), item(4, "Land it", "pending", "high")])
    expect(result.changed).toHaveLength(1)
  })

  test("an empty field counts as not sent", () => {
    expect(TodoMerge.merge(list, [{ id: 3, content: "", status: "completed", priority: "" }]).list[2]).toEqual(
      item(3, "Run the tests", "completed"),
    )
  })
})

test("TodoMerge.numbered reads the number from the position, and one more from a list an older version wrote", () => {
  const row = (position: number, content: string) => ({ position, content, status: "pending", priority: "low" })
  expect(TodoMerge.numbered([row(7, "b"), row(2, "a")]).map((entry) => entry.id)).toEqual([2, 7])
  expect(TodoMerge.numbered([row(0, "a"), row(1, "b")]).map((entry) => entry.id)).toEqual([1, 2])
  // The session has seen numbers up to 71, and 1 was another item then.
  expect(TodoMerge.numbered([row(0, "a"), row(1, "b")], 71).map((entry) => entry.id)).toEqual([72, 73])
  // Nor any that a reader shows who doesn't know that: 1 to 3 here.
  expect(TodoMerge.numbered([row(0, "a"), row(1, "b"), row(2, "c")], 2).map((entry) => entry.id)).toEqual([4, 5, 6])
})

describe("TodoMerge.answer", () => {
  test("names an item closed by its number and doesn't repeat what the model wrote", () => {
    const answer = TodoMerge.answer(
      TodoMerge.merge(list, [{ id: 2, status: "completed" }, { content: "Update the docs" }, { content: "Land it" }]),
    )
    expect(answer).toContain("2 added as 4-5")
    expect(answer).toContain('completed: 2 "Write the migration"')
    expect(answer).not.toContain("Update the docs")
    expect(answer).not.toContain("Read the schema")
  })

  test("repeats a text that something quite different replaced, and not one that was only reworded", () => {
    const answer = (content: string) => TodoMerge.answer(TodoMerge.merge(list, [{ id: 2, content }]))
    expect(answer("Call the dentist on Friday")).toContain("2 was: Write the migration")
    expect(answer("Write the migration, second half")).not.toContain("was:")
  })

  test("shows the open items, all of them, or single ones when asked", () => {
    const lines = (show: string) =>
      TodoMerge.answer(TodoMerge.merge(list, []), show)
        .split("\n")
        .filter((line) => /^\d+ \[/.test(line))
        .map((line) => Number.parseInt(line))
    expect(lines("open")).toEqual([2, 3])
    expect(lines("all")).toEqual([1, 2, 3])
    expect(lines("1, 3")).toEqual([1, 3])
    expect(lines("2-9")).toEqual([2, 3])
  })

  test("gives the new numbers when the list was numbered anew", () => {
    const answer = TodoMerge.answer({
      ...TodoMerge.merge(list, [{ id: 9, status: "completed" }], 71),
      renumbered: true,
    })
    expect(answer).toContain("new numbers")
    expect(answer).toContain("3 [pending, medium] Run the tests")
  })

  test("stays short however long the list is", () => {
    const long = Array.from({ length: 300 }, (_, n) => item(n + 1, `Item ${n + 1} ${"with much to say ".repeat(9)}`))
    expect(TodoMerge.answer(TodoMerge.merge(long, [{ id: 250, status: "completed" }])).length).toBeLessThan(300)
    // The whole list, sent as before.
    expect(
      TodoMerge.answer(
        TodoMerge.merge(
          long,
          long.map(({ id, ...rest }) => rest),
        ),
      ).length,
    ).toBeLessThan(200)
  })
})
