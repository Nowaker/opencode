const SHORT_MACHINE_ID_LENGTH = 8

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

/**
 * The Vibeterm machine that wrote a message, from its `vibeterm.creator` stamp: the machine
 * name as it was when the message was written, else the first eight characters of its
 * machine ID. Undefined when the message has neither a usable name nor an ID. Accepts any
 * value and never throws: a malformed stamp, or one whose property reads throw, names no
 * machine. This is a copy of opencode-tools' `messageMachineLabel` (`_lib/message-machine`),
 * which the dump tools and Portal use; the fork cannot import that checkout, so
 * `test/util/message-machine.test.ts` holds both to the same cases. For people only: nothing
 * sent to a model reads it.
 */
export function messageMachine(message: unknown): string | undefined {
  try {
    const creator = record(record(record(message)?.["vibeterm"])?.["creator"])
    const machine = text(creator?.["machine"])
    if (machine !== undefined) return machine
    const machineId = text(creator?.["machineId"])
    if (machineId !== undefined) return machineId.slice(0, SHORT_MACHINE_ID_LENGTH)
  } catch {
    // A value that cannot be read names no machine.
  }
  return undefined
}

const DETAIL_SEPARATOR_WIDTH = Bun.stringWidth(" · ")

/**
 * The footer details to draw in `room` cells. The machine label is the least important detail,
 * so when the footer would not fit on one row with it, it is left out and nothing else moves:
 * the timing stays on the footer's row and the model keeps its click target.
 */
export function fitFooterDetails<T extends { text: string; machine?: boolean }>(details: T[], room: number): T[] {
  const width = details.reduce((sum, detail, index) => sum + (index ? DETAIL_SEPARATOR_WIDTH : 0) + Bun.stringWidth(detail.text), 0)
  return width <= room ? details : details.filter((detail) => !detail.machine)
}
