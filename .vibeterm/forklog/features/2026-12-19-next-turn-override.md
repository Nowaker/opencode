# A session's next-turn override runs the next prompt once on another profile

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `next-turn-admission` (engine and TUI), landed through `next-turn-land`
- First local commit: `5adda46b22`
- Current local commit(s): `5adda46b22`, `f416177278`, `668590b0fe`, `f30aed97c4`, `801830b4e0`, `27ddabfae0`, `078e45c8ea`, `dc716c2630`, `26ea86eb47`, `05335961a2`, `98a9ff2a69`, `938fb3032c`, `6f8a50aa09`, `1db7f46a42`
- Upstream base when introduced: `006d837c50` (`github/v1`)
- Last checked against upstream: `006d837c50`

## Original request

TBD - the original request reached the authoring sessions through the fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv). The coordinator's brief to the reviewer:

> A "next turn" override: a session can hold one agent/model/variant choice that the next profile-free prompt runs on exactly once, leaving a receipt; the turn after goes back to the session row.

## Goals

- The session's owner holds one pending agent, model and variant. The next prompt that names no profile of its own runs on it once, and the override clears in the same admission transaction.
- That turn leaves exactly one receipt: a notice message the model never reads, with `metadata.vibetermNextTurn` naming the session, input, pending id and profile.
- The session row keeps its own agent and model. The turn after runs on the session row again.

## Non-goals

- v2 sessions.
- Rendering the row in Portal. Vibeterm serves it behind `?nextTurn=1` for Portal to pick up.

## Rationale and constraints

- The override is a one-turn profile (`MessageV2.isOneTurn`, from [one-turn prompt options](./2026-12-15-one-turn-prompt-profile.md)), so every reader of the session's current selection already skips the turn it ran.
- It lives in `metadata.vibeterm.nextTurn`, bound to the session's own ID. A fork or a copy under another ID reads nothing. `withoutRoutingJournals` and the metadata PATCH never copy or overwrite it.
- Writes are compare-and-set on the owner epoch and a revision: 409 returns the owner's state and writes nothing; 503 means this engine does not own the session.
- Derived notices (OMO, bash exits), Vibeterm's own notices (a text part whose metadata names `source` and `kind`), turnless (`noReply`) input, held or paused input, and an input with its own profile never take it. A turnless input would otherwise use up the override without running a turn: Vibeterm sends `wake=never` and `wake=later` deliveries that way.
- The receipt stamp cannot be written by a client: part edits that carry it are refused, and prompt parts are stripped of it on admission.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `5adda46b22` | 2026-12-19 | `GET`/`PUT /session/{id}/next-turn` behind owner epoch and revision; `nextTurnProfile: 1` in `/global/health` | `NextTurn.read`, `NextTurn.mutate`, `Session.updateNextTurn`, `SessionPaths.nextTurn` |
| `f416177278` | 2026-12-19 | the next profile-free prompt takes the override atomically with admission and stores the receipt | `SessionPrompt.createUserMessage` `takeNextTurn`, `NextTurn.receipt`, `NextTurn.receiptFor` |
| `668590b0fe`, `f30aed97c4`, `801830b4e0` | 2026-12-19 | a one-turn turn on another route keeps the standing auto-switch alternate; route rules from `76fe8179d4` hold with one-turn input | `projectTurnHistory` `wroteRow`, `choseProfile` |
| `27ddabfae0` | 2026-12-19 | TUI: the Next turn row in advanced options (ctrl+o) and the transcript's pending and used notices | `component/prompt/next-turn.ts`, `dialog-next-turn.tsx`, `routes/session/next-turn-notice.tsx` |
| `078e45c8ea` | 2026-12-19 | TUI reads and writes the engine's route; opaque revisions; receipt-driven "used" notice | `NextTurnSource`, `engineNextTurn` |
| `dc716c2630` | 2026-12-19 | a turnless (`noReply`) input leaves the override for a turn | `takeNextTurn` |
| `6f8a50aa09` | 2026-12-19 | Vibeterm's own notices (finish, watcher, outbox, abort) leave the override pending | `takeNextTurn` `isVibetermNotice` |
| `05335961a2`, `938fb3032c` | 2026-12-19 | TUI reads the override only for sessions it shows, checks the capability once per client; no key hint for an unbound `prompt_options` | `createNextTurn.watch`, `engineNextTurn`, `instant/session.ts` `optionsKey` |
| `98a9ff2a69` | 2026-12-19 | the composer profile reports a pending override (`profile().nextTurn`); `setProfile` leaves it alone | `TuiComposerProfile.nextTurn` |
| `1db7f46a42` | 2026-12-19 | docs: the Next turn row of the advanced options | `packages/web/src/content/docs/tui.mdx` |

## Verification

See the [landing session record](../sessions/2026-12-19-next-turn-landing.md).
- Live demo on vt-949, hania-arch: [`ses_d6f397315ffe26VWOu2KSAs69c`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d6f397315ffe26VWOu2KSAs69c). A catalog PUT set `anthropic/claude-sonnet-5-5` (a repeat on the old revision got 409); the next prompt ran on Sonnet with one receipt; the prompt after it ran on Opus again; the session row never changed.
- Live end-to-end run of the TUI row by its UI owner [`ses_d7330b9d8ffeRL5ZlHL0O4iIuk`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d7330b9d8ffeRL5ZlHL0O4iIuk) on vt-949 - passed.

## Timeline

- 2026-12-19 [`ses_d71ec0aeeffey7ILFyfdD3I4Q5`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d71ec0aeeffey7ILFyfdD3I4Q5) - engine override, owner route, receipt, TUI wiring, isolated end-to-end check through the Vibeterm catalog on hania-arch.
- 2026-12-19 [`ses_d7330b9d8ffeRL5ZlHL0O4iIuk`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d7330b9d8ffeRL5ZlHL0O4iIuk) - TUI row and transcript notices (`27ddabfae0`).; live end-to-end run on vt-949 passed.
- 2026-12-19 [`ses_d704963e6ffeyPsW2cERRgHmTq`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d704963e6ffeyPsW2cERRgHmTq) - [review and landing](../sessions/2026-12-19-next-turn-landing.md); turnless input fix `dc716c2630`.

## Current maintenance notes

- `isVibetermNotice` keys on Vibeterm's `notifyDeliver` stamping `metadata.source` and `metadata.kind`; a delivery a person or another session sent must never carry that pair, or it would stop taking the override.
- Portal does not render the row yet; Vibeterm serves it behind `?nextTurn=1`.
