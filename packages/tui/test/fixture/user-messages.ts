import type { Part, TextPart } from "@opencode-ai/sdk/v2"
import { parseProvenanceBlock } from "../../src/util/vibeterm-provenance"

type Stored = Omit<TextPart, "id" | "messageID" | "sessionID" | "type" | "text">

/** A message's parts as the server stores them, from what tells them apart. */
export const partsOf = (messageID: string, parts: readonly (Pick<TextPart, "text"> & Stored)[]): Part[] =>
  parts.map((part, index) => ({ id: `prt_${messageID}_${index}`, messageID, sessionID: "ses_test", type: "text", ...part }))

/** A text Vibeterm's inbox delivered, with its record bound to it. */
export function delivered(fields: Readonly<Record<string, string>>, body: string) {
  const lines = Object.entries(fields).map(([key, value]) => `${key}: ${value}`)
  const block = ["[vibeterm_metadata]", ...lines, "[/vibeterm_metadata]"].join("\n")
  const text = `${block}\n\n---\n\n${body}`
  const entries = parseProvenanceBlock(block)
  return { text, metadata: { vibeterm: { schema: 1, provenance: { block, entries, modelText: text } } } }
}

/** A background task's result as OMO stores it, with its mark. */
export function omoNotice(body: string) {
  const head = "[vibeterm_metadata]\ncall: background_task\nstatus: completed\nid: bg_1\n[/vibeterm_metadata]"
  return { text: `${head}\n\n---\n\n${body}`, metadata: { backgroundNotice: { head } } }
}
