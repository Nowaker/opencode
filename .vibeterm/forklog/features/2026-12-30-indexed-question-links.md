# A numbered question reference is one click target

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch: `indexed-question-links`
- First local commit: `ac129e505d` (before review follow-up)
- Current local commit: TBD (review follow-up pending)
- Upstream base when introduced: `f5019b302d` (`upstream/v1`)
- Last checked against upstream: `f5019b302d` (merge base)

## Original request

> in the OpenCode chat, qst_x#2 is drawn and clickable as ONE reference (also in a status row, a tool result and a notice, wherever qst_ ids are links today), and the click passes the number on to Vibeterm.

## Goals and boundaries

- A complete same-row reference can be clicked on the ID, hash, or number, even if its last digit is the last cell in the renderable. The generic ID event retains the bare `target.value` for older plugins and carries the full reference in `target.reference`. If no plugin handles the click, OpenCode copies the full reference.
- A suffix that wraps onto another rendered row is not joined across rows: the ID keeps its bare behavior. A clipped or malformed suffix is not an indexed question link, and existing standalone commit detection still applies.
- The closing Questions block keeps indexed references visible and marks the question at the requested number, not question 1. Issue syntax, other ID kinds, and the HTTP and Portal surfaces are unchanged.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `ac129e505d` (before follow-up) | 2026-12-30 | Rendered-cell recognition, compatible click payload, and indexed list entries | `idAt`, `idUnder`, `TuiClickEvent`, `splitOpenQuestions` |
| TBD | 2026-12-30 | Full indexed reference on unclaimed click | `idClick` in `packages/tui/src/app.tsx` |

## Verification

- The desktop route harness clicks both suffix cells, observes the indexed and legacy plugin callbacks, and exercises clipboard fallback after unregistering them. The clipboard assertion reproduced the bare-ID bug before the follow-up.
- See the [implementation session](../sessions/2026-12-30-indexed-question-links.md) for scope and results.

## Timeline

- 2026-12-30 [Implementation and review follow-up](../sessions/2026-12-30-indexed-question-links.md) - added indexed recognition, status rendering, and clipboard fallback.

## Current maintenance notes

- `packages/tui/src/util/question-ref.ts` is byte-for-byte from opencode-tools `b034e1f18ee24b449c3ef30436fe1703fad7e8fb:_lib/vibeterm-questions/question-ref.ts`. `test/util/question-ref.test.ts` pins the Git blob and documents the comparison command. Update the source and pin together; do not fork the grammar.
