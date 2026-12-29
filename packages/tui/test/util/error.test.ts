import { describe, expect, test } from "bun:test"
import { errorData, errorDetails, errorFormat, errorMessage, errorSize, errorTitle } from "../../src/util/error"

describe("util.error", () => {
  test("formats native Error instances", () => {
    const err = new Error("boom")
    expect(errorMessage(err)).toBe("boom")
    expect(errorFormat(err)).toContain("boom")

    const data = errorData(err)
    expect(data.type).toBe("Error")
    expect(data.message).toBe("boom")
    expect(String(data.formatted)).toContain("boom")
  })

  test("extracts message from record-like values", () => {
    const err = { message: "bad input", code: "E_BAD" }
    expect(errorMessage(err)).toBe("bad input")

    const data = errorData(err)
    expect(data.message).toBe("bad input")
    expect(data.code).toBe("E_BAD")
  })

  test("titles an error with its first sentence, out of a JSON envelope", () => {
    const stored = (message: string) => ({ name: "UnknownError", data: { message } })
    expect(errorTitle(stored('{"type":"api_error","message":"It broke. Try again later."}'))).toBe("It broke")
    expect(errorTitle(stored('{"type":"error","error":{"message":"Overloaded"}}'))).toBe("Overloaded")
    expect(errorTitle(stored("Invalid value: 'tools.defer_loading'\nmore"))).toBe("Invalid value: 'tools.defer_loading'")
    expect(errorTitle(stored("x".repeat(400)))).toHaveLength(160)
  })

  test("details keep the message as it came and every other field", () => {
    const details = errorDetails({ name: "APIError", data: { message: '{"a":1}', statusCode: 502, responseBody: "<html>" } })
    expect(details).toStartWith('{"a":1}\n\n')
    for (const kept of ["APIError", "502", "<html>"]) expect(details).toContain(kept)
    expect(errorSize({ name: "ab", data: { list: ["cd", { e: "f" }], n: 1, none: null } })).toBe(23)
  })

  test("never returns bare {} for opaque object errors", () => {
    expect(errorFormat({})).not.toBe("{}")
    expect(errorFormat({})).toContain("no message")

    class OpaqueError {}
    const opaque = new OpaqueError()
    Object.defineProperty(opaque, "secret", { value: "hidden", enumerable: false })
    expect(errorFormat(opaque)).not.toBe("{}")
    expect(errorFormat(opaque)).toContain("OpaqueError")
  })

  test("handles opaque throwables with custom toString", () => {
    const err = {
      toString() {
        return "ResolveMessage: Cannot resolve module"
      },
    }

    expect(errorMessage(err)).toBe("ResolveMessage: Cannot resolve module")

    const data = errorData(err)
    expect(data.message).toBe("ResolveMessage: Cannot resolve module")
    expect(String(data.formatted)).toContain("ResolveMessage")
  })
})
