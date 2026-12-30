import { describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { createHumanSubmission, paneCoverage, withoutFences, type SubmitKey } from "../../src/prompt/human-submission"

type Options = {
  /** How the fence reaches the reader: whole, in two reads, or not until tmux has answered. */
  fence?: "whole" | "split" | "late" | "never"
  /** Changes tmux's answer to the closing fence; the opening one is always answered. */
  answer?: (output: string) => string | Promise<string>
}

// A pane's two ends: what tmux recorded writing to it, and a terminal that reads it and reports Enter as a key.
async function pane(options: Options = {}) {
  const stdin = Object.assign(new EventEmitter(), { isRaw: true })
  const keyInput = new EventEmitter()
  // The reader started late: tmux had already written 40 bytes.
  const records = [{ length: 40, trusted: false }]
  const total = () => records.reduce((sum, record) => sum + record.length, 0)
  const keys: (SubmitKey | undefined)[] = []
  const requests: AbortSignal[] = []
  let opened = false
  const header = () => `epoch 7 cursor ${total()} first 3 next ${3 + records.length}`
  const submission = createHumanSubmission(
    { stdin, keyInput } as unknown as Parameters<typeof createHumanSubmission>[0],
    async (signal) => {
      requests.push(signal)
      const nonce = "0123456789abcdef".repeat(2)
      const bytes = `\x1b]9997;fence;${nonce}\x1b\\`
      const start = total()
      records.push({ length: bytes.length, trusted: false })
      const fenced = `${header()} fence ${start} ${bytes.length} ${nonce}`
      const parts = options.fence === "split" ? [bytes.slice(0, 20), bytes.slice(20)] : [bytes]
      const deliver = () => parts.forEach((part) => stdin.emit("data", Buffer.from(part)))
      if (options.fence === "late") setImmediate(deliver)
      if (options.fence !== "late" && (options.fence !== "never" || !opened)) deliver()
      const lines = records.map((record, index) => {
        const from = records.slice(0, index).reduce((sum, item) => sum + item.length, 0)
        return `${3 + index} ${from} ${record.length} ${record.trusted ? "t" : "u"}`
      })
      const output = ["1", fenced, header(), ...lines, ""].join("\n")
      return options.answer && opened ? options.answer(output) : output
    },
  )
  // Attached after the submission's own listener, as the renderer attaches its listener again on resume.
  stdin.on("data", (chunk: Buffer) => {
    const raw = chunk.toString().match(/\r|u$/)?.[0]
    if (!raw) return
    keyInput.emit("keypress", { raw: raw === "u" ? "\x1b[13u" : raw })
    keys.push(submission.key())
  })
  await submission.watch(true)
  opened = true
  return {
    stdin,
    submission,
    requests,
    /** Bytes that reach the terminal without tmux, as TIOCSTI's do. */
    inject: (text: string) => void stdin.emit("data", Buffer.from(text)),
    /** Bytes tmux wrote that another reader of the terminal took. */
    lose: (text: string) => void records.push({ length: text.length, trusted: true }),
    /** One read by the terminal, made of one or more writes by tmux. */
    read(...writes: [text: string, trusted: boolean][]) {
      writes.forEach(([text, trusted]) => records.push({ length: text.length, trusted }))
      stdin.emit("data", Buffer.from(writes.map(([text]) => text).join("")))
    },
    async origin() {
      const key = keys.at(-1)
      if (!key) throw new Error("no key was read")
      return submission.origin(key)
    },
    async proven() {
      const key = keys.at(-1)
      if (!key) throw new Error("no key was read")
      return (await submission.origin(key)) === "human"
    },
  }
}

describe("human submission", () => {
  for (const fence of ["whole", "split", "late"] as const) {
    test(`an Enter from an attached terminal is proven, whatever tmux wrote around it (fence ${fence})`, async () => {
      const rig = await pane({ fence })
      rig.read(["written by an agent", false])
      rig.read(["\r", true])
      rig.read(["\x1b[I", false])
      expect(await rig.proven()).toBe(true)
    })
  }

  test("an Enter tmux wrote itself is not, even between keys from a terminal", async () => {
    const rig = await pane()
    rig.read(["typed", true])
    rig.read(["\r", false])
    rig.read(["typed", true])
    expect(await rig.proven()).toBe(false)
  })

  test("an Enter counts as untrusted only where every byte that could be its own was measured to be", async () => {
    const sent = await pane()
    sent.read(["\r", false])
    expect(await sent.origin()).toBe("untrusted")

    const mixed = await pane()
    mixed.read(["x", false], ["\r", true])
    expect(await mixed.origin()).toBeUndefined()

    const shifted = await pane()
    shifted.read(["\r", false])
    shifted.lose("x")
    expect(await shifted.origin()).toBeUndefined()

    const unmeasured = await pane({ answer: () => "\n" })
    unmeasured.read(["\r", false])
    expect(await unmeasured.origin()).toBeUndefined()
  })

  test.each([
    { reads: "read apart", split: 12 },
    { reads: "read at once", split: 0 },
    { reads: "with the release cut in two", split: 15 },
  ])("a click is proven by the bytes of its release, also right after the opening fence: $reads", async ({ split }) => {
    for (const trusted of [true, false]) {
      const rig = await pane()
      let click: SubmitKey | undefined
      rig.stdin.on("data", (chunk: Buffer) => {
        if (chunk.toString().endsWith("m")) click = rig.submission.click({ x: 99, y: 37 })
      })
      const bytes = "\x1b[<0;100;38M\x1b[<0;100;38m"
      if (split) rig.read([bytes.slice(0, split), trusted])
      rig.read([bytes.slice(split), trusted])
      if (!click) throw new Error("no click was read")
      expect(await rig.submission.origin(click)).toBe(trusted ? "human" : "untrusted")
    }
  })

  test("a read that mixes both, or a key only partly from a terminal, is not", async () => {
    const mixed = await pane()
    mixed.read(["x", false], ["\r", true])
    expect(await mixed.proven()).toBe(false)

    const partial = await pane()
    partial.read(["\x1b[13", false])
    partial.read(["u", true])
    expect(await partial.proven()).toBe(false)

    const whole = await pane()
    whole.read(["\x1b[13", true])
    whole.read(["u", true])
    expect(await whole.proven()).toBe(true)
  })

  const unusable: Record<string, (output: string) => string> = {
    "a tmux without the feature": () => "\n",
    "a later version": (output) => output.replace(/^1/, "2"),
    "records with a gap": (output) => [...output.split("\n").slice(0, 3), "gap", ""].join("\n"),
    "an epoch that changed in between": (output) => output.replace(/epoch 7(?! .* fence)/, "epoch 8"),
    "a pane that started over since the opening fence": (output) => output.replaceAll("epoch 7", "epoch 8"),
    "records that stop short of the cursor": (output) => output.trimEnd().split("\n").slice(0, -1).join("\n"),
    "a failed command": () => {
      throw new Error("no server running")
    },
  }
  for (const [name, answer] of Object.entries(unusable)) {
    test(`${name} proves nothing`, async () => {
      const rig = await pane({ answer })
      rig.read(["\r", true])
      expect(await rig.proven()).toBe(false)
    })
  }

  for (const [name, options] of [
    ["a fence that never arrives", { fence: "never" }],
    ["a tmux that never answers", { answer: () => new Promise<string>(() => {}) }],
  ] as const) {
    test(`${name} proves nothing, and holds the prompt only for a moment`, async () => {
      const rig = await pane(options)
      rig.read(["\r", true])
      expect(await rig.proven()).toBe(false)
    }, 5_000)
  }

  test("an Enter put into the terminal behind tmux's back is not, though a real key after it lines up", async () => {
    const rig = await pane()
    rig.inject("\r")
    rig.read(["x", true])
    expect(await rig.proven()).toBe(false)
    // That closing fence is where counting starts over.
    rig.read(["\r", true])
    expect(await rig.proven()).toBe(true)
  })

  test("an Enter tmux wrote is not, when another reader took a real key before it", async () => {
    const rig = await pane()
    rig.read(["\r", false])
    rig.lose("x")
    expect(await rig.proven()).toBe(false)
  })

  test("two Enters in quick succession are both proven", async () => {
    const rig = await pane({ fence: "late" })
    rig.read(["\r", true])
    const first = rig.proven()
    rig.read(["\r", true])
    expect(await Promise.all([first, rig.proven()])).toEqual([true, true])
  })

  test("a key read before the opening fence proves nothing", async () => {
    const rig = await pane()
    rig.stdin.emit("pause")
    rig.read(["\r", true])
    rig.stdin.emit("resume")
    expect(await rig.proven()).toBe(false)
  })

  test("after an editor had the terminal, a new opening fence makes the next Enter provable", async () => {
    const rig = await pane()
    rig.stdin.emit("pause")
    rig.lose("typed in the editor")
    rig.stdin.emit("resume")
    // The fake answers without I/O, so the new fence has been read once the pending microtasks have run.
    await new Promise((resolve) => setImmediate(resolve))
    rig.read(["\r", true])
    expect(await rig.proven()).toBe(true)
  })

  test("reading that stopped after the key, or left raw mode, proves nothing", async () => {
    const suspended = await pane()
    suspended.read(["\r", true])
    suspended.stdin.emit("pause")
    expect(await suspended.proven()).toBe(false)

    const cooked = await pane()
    cooked.read(["\r", true])
    cooked.stdin.isRaw = false
    expect(await cooked.proven()).toBe(false)
    cooked.read(["\r", true])
    expect(cooked.submission.key()).toBeUndefined()
  })

  test("a fence still being asked for is called off when something else gets the terminal", async () => {
    const rig = await pane({ answer: () => new Promise<string>(() => {}) })
    void rig.submission.watch(true)
    await new Promise((resolve) => setImmediate(resolve))
    expect(rig.requests.map((signal) => signal.aborted)).toEqual([false, false])
    rig.stdin.emit("pause")
    expect(rig.requests[1]?.aborted).toBe(true)
  })

  test("a TUI that exits sends a prompt still waiting for its proof, and asks for no more fences", async () => {
    const rig = await pane({ answer: () => new Promise<string>(() => {}) })
    rig.read(["\r", true])
    const proof = rig.proven()
    await new Promise((resolve) => setImmediate(resolve))
    rig.submission.dispose()
    // Far sooner than the timeout that would also end the wait.
    expect(await Promise.race([proof, new Promise((resolve) => setImmediate(resolve, "still waiting"))])).toBe(false)
    await rig.submission.watch(true)
    expect(rig.requests).toHaveLength(2)
  })

  test("a terminal whose path cannot be read is no reason to fail", () => {
    const stdin = { fd: 1_000_000 } as unknown as Parameters<typeof paneCoverage>[0]
    expect(paneCoverage(stdin, { TMUX: "/tmp/tmux-1/default,1,0", TMUX_PANE: "%1" })).toBeUndefined()
  })

  test("fences are taken out of a paste, even from inside a character", () => {
    const fence = Buffer.from(`\x1b]9997;fence;${"0123456789abcdef".repeat(2)}\x1b\\`)
    const pasted = Buffer.from("é \x1b[1mbold\x1b[0m")
    const bytes = Buffer.concat([pasted.subarray(0, 1), fence, pasted.subarray(1), fence])
    expect(withoutFences(bytes).toString()).toBe(pasted.toString())
  })

  test("only a key being read right now can be claimed", async () => {
    const rig = await pane()
    expect(rig.submission.key()).toBeUndefined()
    rig.read(["\r", true])
    await Promise.resolve()
    expect(rig.submission.key()).toBeUndefined()
  })
})
