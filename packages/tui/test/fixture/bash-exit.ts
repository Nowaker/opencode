import type { TextPart } from "@opencode-ai/sdk/v2"

/** The body of Vibeterm's exit notice, as opencode-tools `formatBashExitNotice` writes it. */
export function bashExit(exit: { id: string; status: string; exitCode?: number; command?: string; output?: string }) {
  return [
    "<system-reminder>",
    `[BASH COMMAND ${exit.status.toUpperCase()}]`,
    "[SYSTEM NOTIFICATION - NOT USER INPUT] A background command you started has exited.",
    "<task-notification>",
    `<task-id>${exit.id}</task-id>`,
    `<status>${exit.status}</status>`,
    ...(exit.exitCode === undefined ? [] : [`<exit-code>${exit.exitCode}</exit-code>`]),
    `<command>${exit.command ?? "make"}</command>`,
    `<summary>Background command ${exit.status} after 6m 47s</summary>`,
    ...(exit.output ? ["<output-tail>", exit.output, "</output-tail>"] : []),
    "</task-notification>",
    "</system-reminder>",
  ].join("\n")
}

/** A text Vibeterm delivered, with the record that is bound to it. */
export function delivered(body: string, call = "vibeterm_bash_exit"): TextPart {
  const block = `[vibeterm_metadata]\ncall: ${call}\nvibeterm: nas\n[/vibeterm_metadata]`
  const text = `${block}\n\n---\n\n${body}`
  const entries = [
    { key: "call", value: { kind: "scalar", value: call } },
    { key: "vibeterm", value: { kind: "scalar", value: "nas" } },
  ]
  return {
    id: "prt_delivered",
    sessionID: "ses_delivered",
    messageID: "msg_delivered",
    type: "text",
    text,
    metadata: { vibeterm: { schema: 1, provenance: { modelText: text, block, entries } } },
  }
}
