# A session's next-turn override runs the next prompt once on another profile

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `next-turn-admission` (engine and TUI), landed through `next-turn-land`
- First local commit: `5adda46b22`
- Current local commit(s): `5adda46b22`, `f416177278`, `668590b0fe`, `f30aed97c4`, `801830b4e0`, `27ddabfae0`, `078e45c8ea`, `dc716c2630`, `26ea86eb47`, `05335961a2`, `98a9ff2a69`, `938fb3032c`, `6f8a50aa09`, `1db7f46a42`, `accd26db1c`
- Upstream base when introduced: `006d837c50` (`github/v1`)
- Last checked against upstream: `006d837c50`

## Original request

Damian, `msg_28cc6546f001Bw09XMcGKThXaL` in [`ses_db3847fb5ffejnoEK26vSvBe4c`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_db3847fb5ffejnoEK26vSvBe4c), 2026-12-18 23:28 CST:

> probably as a field for own session next turn agent/model/variant override - unless of course an external vtss passes it explicitly, for example. and it probably lives there once, until it has been "used", after it caused an override, it goes away and will no longer override. a user-visible-only no-AI message should show up in the chat log when an override event triggers. when it's "queued", and hasn't triggered yet, as the last entry in the chat log, it shows up as user-visible-only no-AI message informing about it, e.g. that the override is set to to this agent - model - variant. use agent colors etc.

It reached the authoring sessions through the fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv). The coordinator's brief to the reviewer:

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
| `accd26db1c` | 2026-12-23 | the used notice names the agent that ran, and the receipt records the one the input asked for | `NextTurn.receipt` `requested`, `routes/session/next-turn-notice.tsx` |

opencode-tools `master`: `5482e6b3e` owner-socket `POST /next-turn`, `f4137c497` the `session.nextTurn` catalog row behind `?nextTurn=1` (advertised `sessionOptions.nextTurn: 1`, 409 `{error, catalog}`), `478ebe13b` the isolated end-to-end test `tests/cross-provider-switch/next-turn.test.ts`, `dd634df44` a note that a 503 after a write can hide an applied write.

## Verification

See the [landing session record](../sessions/2026-12-19-next-turn-landing.md).
- Live demo on vt-949, hania-arch: [`ses_d6f397315ffe26VWOu2KSAs69c`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d6f397315ffe26VWOu2KSAs69c). A catalog PUT set `anthropic/claude-sonnet-5-5` (a repeat on the old revision got 409); the next prompt ran on Sonnet with one receipt; the prompt after it ran on Opus again; the session row never changed.
- Live end-to-end run of the TUI row by its UI owner [`ses_d7330b9d8ffeRL5ZlHL0O4iIuk`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d7330b9d8ffeRL5ZlHL0O4iIuk) on vt-949 - passed.

## Timeline

- 2026-12-19 [`ses_d71ec0aeeffey7ILFyfdD3I4Q5`](../sessions/2026-12-19-next-turn-override.md) - engine override, owner route, receipt, TUI wiring, isolated end-to-end check through the Vibeterm catalog on hania-arch.
- 2026-12-19 [`ses_d7330b9d8ffeRL5ZlHL0O4iIuk`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d7330b9d8ffeRL5ZlHL0O4iIuk) - TUI row and transcript notices (`27ddabfae0`).; live end-to-end run on vt-949 passed.
- 2026-12-19 [`ses_d704963e6ffeyPsW2cERRgHmTq`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d704963e6ffeyPsW2cERRgHmTq) - [review and landing](../sessions/2026-12-19-next-turn-landing.md); turnless input fix `dc716c2630`.
- 2026-12-30 [`ses_d68025cadffeGgP6I9MAZi391s`](../sessions/2026-12-30-first-prompt-picks-and-records.md) - branch `notice-agent-ran`. After a compaction stored the prompt again under a new ID, the notice still names the agent picked at admission.

## Current maintenance notes

- `isVibetermNotice` keys on Vibeterm's `notifyDeliver` stamping `metadata.source` and `metadata.kind`; a delivery a person or another session sent must never carry that pair, or it would stop taking the override.
- Portal does not render the row yet; Vibeterm serves it behind `?nextTurn=1`.
- `test/server/httpapi-next-turn.test.ts` starts a real worker: run it alone, never in one `bun test` with fixture-based session tests, and expect it to need more than its 25 s on a loaded host (it passed with `--timeout 120000` on m4max and timed out 3 of 3 at 25 s on hania-arch at load 55-70).
- The modal row never uses the warning color, because an agent's own color can be the warning color (`plan` gets it in the default agent set): the agent keeps its color, and the model and `· until used` stay in the row's muted text. `test/routes/session/next-turn.test.tsx` checks both colors against the theme.
