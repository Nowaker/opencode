# session/synthetic

## POST /api/session/{sessionID}/synthetic

Durably admit synthetic input by default and start the agent unless resume is false or the session has a staged revert. Retrying the same ID returns the original item; reusing it for another session or kind fails with 409. With mode: append, immediately append history without inbox input or execution changes and return only its message ID; resume and delivery are forbidden. Ignored messages are excluded from model requests and compaction. Append support is advertised by syntheticAppend.

Body:
- `id?: string`
- `text: string`
- `description?: string`
- `ignored?: boolean`
- `metadata?: Record<string, unknown>`
- `mode?: "append"`
- `delivery?: "steer" | "queue"` steer delivers before the agent's next model call, even mid-work. queue waits until the agent finishes its current work, then delivers one queued item at a time. Sending defaults to steer.
- `resume?: boolean`

Returns: `{ data: Session.SyntheticResult }`

## Types

- `Session.Inbox.Synthetic`: `{ id: string; sessionID: string; time: { created }; type: "synthetic"; payload: Session.Inbox.SyntheticPayload; delivery: "steer" | "queue" }`
- `Session.Inbox.SyntheticPayload`: `{ text: string; description?: string; ignored?: boolean; metadata?: Record<string, unknown> }`
- `Session.SyntheticAppendResult`: `{ id: string }`
- `Session.SyntheticResult`: `Session.Inbox.Synthetic | Session.SyntheticAppendResult`
