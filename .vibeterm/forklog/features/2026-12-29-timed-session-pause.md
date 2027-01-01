# A session pause can carry an end time

- Development branch: `timed-session-pause`, based on `3220680687`.
- Landed commit: `c4b08dd2ed` stores the end time with the pause.
- `POST /session/{id}/pause` accepts optional `until` as Unix epoch milliseconds. An omitted end is indefinite. The deadline is stored in `session.metadata.pause.until` and published in `session.pause.updated`.
- Repeating a pause returns the original record and end. A person taking over a program's pause uses the new request's end or none. Subagents inheriting a pause carry the same deadline and are released through the root.
- `/global/health` advertises `session.pause.until.v1` so Vibeterm can refuse a timed request before an older owner silently drops it.
- OpenCode does not schedule a release. Vibeterm dispatches the exact guarded unpause through its start queue, respecting memory and working-session limits. A manual unpause clears the record and hence the deadline.
- Engine coverage: `packages/opencode/test/session/pause.test.ts` and `packages/opencode/test/server/prompt-admission.test.ts`.
