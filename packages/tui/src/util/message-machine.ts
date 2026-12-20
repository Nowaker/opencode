import type { Message } from "@opencode-ai/sdk/v2"

const SHORT_MACHINE_ID_LENGTH = 8

/**
 * The Vibeterm machine that wrote a message, from its `vibeterm.creator` stamp: the machine
 * name as it was when the message was written, else the start of its machine id. Undefined
 * when the message names no machine. Vibeterm's dump tools and Portal label it the same way
 * (opencode-tools `_lib/message-machine`). For people only: nothing sent to a model reads it.
 */
export function messageMachine(message: Pick<Message, "vibeterm">): string | undefined {
  const creator = message.vibeterm?.creator
  const machine = creator?.machine?.trim()
  if (machine) return machine
  const id = creator?.machineId?.trim()
  return id ? id.slice(0, SHORT_MACHINE_ID_LENGTH) : undefined
}
