# A hand pick survives the first prompt, notices name the agent that ran, and every send is recorded

## Identity

- Workday: 2026-12-30
- Session: `ses_d68025cadffeGgP6I9MAZi391s`
- Agent/platform: Sisyphus - ultraworker / macOS (mini), tested on other machines
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `first-prompt-pick`, `notice-agent-ran`, `record-every-send`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `75d9f1c4c5`, `dfccf297ab`; `accd26db1c`, `7a6871ceb0`, `638f425cdd`; `0d3fb20e78`
- Forklog commit: this file's introducing commit

## User requests

None from a person for these commits. They close gaps that reviews of this session's earlier work had left open. `ses_d63d4bd4cffe1wuhnRs1HsBQAu` on the last one, 2026-12-30:

> And please try the resend after unarchive with a real kill as well before it ships.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Hand pick stays](../features/2026-12-24-hand-pick-stays.md) | changed | `adopt-latest-selection.test.tsx`, `prompt-startup-draft.test.ts` |
| [Next-turn override](../features/2026-12-19-next-turn-override.md) | changed | `next-turn.test.ts` and `next-turn.test.tsx`, `httpapi-next-turn.test.ts` |
| [Queued prompts match](../features/2026-12-22-queued-prompt-match.md) | changed | `queued-prompt-order.test.tsx` |
| [TUI composer read](../features/2026-09-27-tui-composer-read.md) | changed | `prompt-archive.test.tsx` |

## Other delivered work

- `7a6871ceb0`: the turn summary of `opencode --mini` names the agent the turn's steps ran on, not the one the prompt was sent with.

## Verification

- `ses_d3a0adb81ffeHTKcNzq6lvIRc6` read `dfccf297ab` and `638f425cdd` and accepted both. On the desktop, `adopt-latest-selection` and `prompt-startup-draft` passed (68 tests each), and the next-turn, queued-prompt-order, session-data and footer tests passed (41 and 47). Types of opencode and tui clean.
- `ses_d3f17933affe6G8dyOmqH8wS3T` read `0d3fb20e78` and its opencode-tools half and accepted both.
- `0d3fb20e78` with `5c6f865a40`: OpenCode was killed right after an Enter in eight real runs, among them a `!command` and a resend after an unarchive. The text was offered again each time. Without the change, the text of those two is lost.

## Build and install

- Not built or installed by this session. All six commits are in `after-build-eight`.

## Commit provenance

- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`

## Unknowns and blocked verification

- `chat-find.test.tsx`, which `accd26db1c` changes, was not run by the reviewer.
- The complete opencode-tools suite with `5c6f865a40` was still running when this was written.
