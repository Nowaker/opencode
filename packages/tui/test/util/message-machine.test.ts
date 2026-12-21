import { describe, expect, test } from "bun:test"
import { fitFooterDetails, messageMachine } from "../../src/util/message-machine"

const creator = (fields: Record<string, unknown>) => ({ role: "assistant", vibeterm: { creator: fields } })
const throwing = (key: string) =>
  Object.defineProperty({}, key, {
    enumerable: true,
    get() {
      throw new Error("boom")
    },
  })

// The cases opencode-tools' `_lib/message-machine/index.test.ts` holds `messageMachineLabel` to, with the
// label it gives. That helper answers "?" where this one answers undefined; every other answer is the same.
const PARITY: [string, unknown, string][] = [
  ["a recorded name", creator({ machineId: "8b1f2c3d-aaaa", machine: "mini", source: "stamped" }), "mini"],
  ["a padded name, trimmed", creator({ machineId: "8b1f2c3d-aaaa", machine: "  m4max  " }), "m4max"],
  ["no name: eight characters of the ID", creator({ machineId: "8b1f2c3d-aaaa-bbbb", machine: null }), "8b1f2c3d"],
  ["a blank name: eight characters of the ID", creator({ machineId: "8b1f2c3d-aaaa-bbbb", machine: "  " }), "8b1f2c3d"],
  ["a numeric name falls back to the ID", creator({ machineId: "8b1f2c3d-aaaa-bbbb", machine: 7 }), "8b1f2c3d"],
  ["undefined", undefined, "?"],
  ["null", null, "?"],
  ["a string", "x", "?"],
  ["a number", 3, "?"],
  ["an array", [], "?"],
  ["an empty object", {}, "?"],
  ["a null vibeterm", { vibeterm: null }, "?"],
  ["a string creator", { vibeterm: { creator: "mini" } }, "?"],
  ["an empty creator", creator({}), "?"],
  ["a numeric name and boolean ID", creator({ machine: 7, machineId: false }), "?"],
  ["a numeric name and object ID", creator({ machine: 7, machineId: { id: "8b1f2c3d" } }), "?"],
  ["a throwing vibeterm", throwing("vibeterm"), "?"],
  ["a throwing creator", { vibeterm: throwing("creator") }, "?"],
  ["a throwing name", { vibeterm: { creator: throwing("machine") } }, "?"],
  [
    "a throwing proxy",
    new Proxy(
      {},
      {
        get() {
          throw new Error("boom")
        },
      },
    ),
    "?",
  ],
]

describe("messageMachine", () => {
  for (const [name, value, label] of PARITY)
    test(`matches messageMachineLabel: ${name}`, () => {
      expect(messageMachine(value)).toBe(label === "?" ? undefined : label)
    })
})

describe("fitFooterDetails", () => {
  const details = [
    { text: "Build" },
    { text: "Model" },
    { text: "@m4max", machine: true },
    { text: "2ms" },
  ]

  test("keeps every detail when they fit", () => {
    // "Build · Model · @m4max · 2ms" is 28 cells.
    expect(fitFooterDetails(details, 28)).toEqual(details)
  })

  test("leaves out only the machine when they do not", () => {
    expect(fitFooterDetails(details, 27).map((detail) => detail.text)).toEqual(["Build", "Model", "2ms"])
  })
})
