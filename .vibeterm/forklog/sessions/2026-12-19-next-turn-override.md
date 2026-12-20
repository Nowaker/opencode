# The session's next-turn override, engine to TUI and catalog

## Identity

- Workday: 2026-12-19
- Session: [`ses_d71ec0aeeffey7ILFyfdD3I4Q5`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d71ec0aeeffey7ILFyfdD3I4Q5) (Claude takeover of the stalled GPT subagent `ses_d8500434bffemi5BZo4yQiXtEl`)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-5` / darwin (m4max); builds and the end-to-end run on hania-arch
- Repository: `webapps/opencode`, plus `nowaker/opencode-tools`
- Integration branch: `dev-nowaker`
- Development branch(es): `next-turn-admission`, `next-turn-followups`; opencode-tools `next-turn-options`
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Landing record: [2026-12-19 next-turn landing](./2026-12-19-next-turn-landing.md)
- Source result commit(s): `e3cec4d1ec`, `f30aed97c4`, `668590b0fe`, `5adda46b22`, `f416177278`, `ee3cd85c39`, `801830b4e0`, `27ddabfae0` (cherry-pick of `ses_d7330b9d8ffeRL5ZlHL0O4iIuk`'s `4fb1c43675`), `078e45c8ea`, `05335961a2`, `938fb3032c`, `98a9ff2a69`, `6f8a50aa09`, `1db7f46a42`; landed by reviewer `ses_d704963e6ffeyPsW2cERRgHmTq` in `8fd2416534`
- Forklog commit: this file's introducing commit

## User requests

Damian, `msg_28cc6546f001Bw09XMcGKThXaL`:

> probably as a field for own session next turn agent/model/variant override - unless of course an external vtss passes it explicitly, for example. and it probably lives there once, until it has been "used", after it caused an override, it goes away and will no longer override. a user-visible-only no-AI message should show up in the chat log when an override event triggers. when it's "queued", and hasn't triggered yet, as the last entry in the chat log, it shows up as user-visible-only no-AI message informing about it, e.g. that the override is set to to this agent - model - variant. use agent colors etc.

Fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv):

> Merge origin/dev-nowaker into your branch (no rebase of the merge commits), resolve conflicts so the one-turn/next-turn route fits that rule: a one-turn override is an explicit per-turn profile, it never rewrites the session row, and the turn after it goes back to the row. Make the regression tests prove both.
> Fix the one-turn sticky regression with a test that fails first.

> 2. TUI production source. Take over the rest of ses_d7330b9d8ffe's TUI work. [...] Wire NextTurnSource to the real engine route [...] 3. Tools catalog. Only the `session.nextTurn` / `sessionOptions.nextTurn:1` part from ses_d8872c791ffe. [...] 4. Real end-to-end check on an isolated engine, with a throwaway tmux socket and scratch XDG + OPENCODE_TOOLS_DATA_DIR + OPENCODE_PLUGINS_DATA_DIR.

Reviewer `ses_d704963e6ffeyPsW2cERRgHmTq` sent follow-ups a-e (reads per session, `setProfile` against a pending override, the instant key hint, docs, and which deliveries may use the override); the coordinator approved policy (e) as built.

## Goals

- One owner-held next-turn override, used once by the next turn somebody asked for, with model-hidden pending and used notices.
- A one-turn profile never writes the session row and never takes or ends the session's standing auto-switch alternate.

## Constraints and non-goals

- No push to `dev-nowaker`, no install or restart; landing belonged to the reviewer.
- No QA on a live tmux socket or the live `opencode.db`. Heavy runs on hania-arch, not m4max.
- v2 and Portal rendering not in scope.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` | `next-turn-admission` | `0cf2f68a12` | `078e45c8ea` | merges of `dev-nowaker` `aff13c832e` and `482805e2b4`, feature commits |
| `webapps/opencode` | `next-turn-followups` | `next-turn-land` `b9b4822cbb` | `1db7f46a42` | review follow-ups |
| `webapps/opencode` | `dev-nowaker` | - | `8fd2416534` | landed by `ses_d704963e6ffeyPsW2cERRgHmTq` |
| `nowaker/opencode-tools` | `next-turn-options` | `e576d758f` | `adfc32165` | owner path, catalog row, end-to-end test; landed on `master` as `5482e6b3e`, `f4137c497`, `478ebe13b` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A session's next-turn override](../features/2026-12-19-next-turn-override.md) | new | `next-turn.test.ts`, `httpapi-next-turn.test.ts`, TUI `next-turn` tests, hania-arch end-to-end |
| [One-turn agent, model and variant in prompt options](../features/2026-12-15-one-turn-prompt-profile.md) | fixed: a one-turn turn on another route keeps the standing alternate (`668590b0fe`); a one-turn input never counts as the row's writer (`e3cec4d1ec`) | matrix case red before the fix with episode `returned` |
| [A delivered prompt runs on its own or the session's profile](../features/2026-12-19-delivered-prompt-profile.md) | merged with one-turn: `choseProfile` and `wroteRow` | `prompt.test.ts` one-turn delivery case, red without `wroteRow` |
| [The prompt's advanced options modal](../features/2026-12-16-advanced-options-modal.md) | extended: Next turn row under **This session** | TUI `next-turn` tests |
| [A TUI plugin sets the composer's agent, model and variant](../features/2026-12-19-tui-set-profile.md) | extended: `profile.nextTurn` (`98a9ff2a69`) | `set-profile.test.tsx` new case, red without the change |

## Verification

- `bun test test/session/prompt.test.ts test/session/auto-switch-v1-matrix.test.ts` (packages/opencode, m4max) - 157/157 after `668590b0fe`; the sticky case failed first.
- `bun test test/session/next-turn.test.ts` - 7 pass on `next-turn-followups`; `test/server/httpapi-next-turn.test.ts` - 1 pass with `--timeout 120000`.
- `bun test test/session/prompt.test.ts` - 133/136 on `next-turn-followups`, the same 3 plugin-fixture timeouts as on `next-turn-land` (owned by `ses_d721526c6ffeaXmV9lPCDxrq2x`).
- packages/tui: next-turn component + route 11/11, set-profile + instant/session 17/17, prompt-options + prompt-control 45/45, home-layout + adopt-latest-selection 37/37.
- `bun typecheck` clean in packages/opencode, tui, plugin and sdk/js; opencode-tools `bun typecheck.ts` 0 errors across 4 projects (m4max, idle; hania-arch stopped it for memory).
- opencode-tools `tests/cross-provider-switch/next-turn.test.ts` against a `next-turn-admission` build on hania-arch - 1 pass in 348 s at load ~50.

## Build and install

- Build command: `bun run script/build.ts --single --skip-install --skip-embed-web-ui` in the hania-arch worktree, test artifact only.
- Installed artifact: not installed by this session; `ses_d7330b9d8ffeRL5ZlHL0O4iIuk` reported checking installed `1.19.5-vt-949-006d837c50`.
- Running services: none restarted.

## Commit provenance

- See source result commits above.
- Required trailer: `AI-Session-ID: ses_d71ec0aeeffey7ILFyfdD3I4Q5`

## Unknowns and blocked verification

- `httpapi-next-turn.test.ts` has not passed on its own 25 s limit on a loaded host; a run on a quiet host is still owed.
- No check with an older engine (no route) live; covered by the TUI rig and the health capability check.
