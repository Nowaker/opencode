# A failed turn says what went wrong

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `turn-error-card` (patch), `fix/refused-prompt-in-chat`
- First local commit: `d4830bb835`
- Current local commit(s): `d4830bb835`, `719efa3b94`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Original request

> need to print this error (and others) nicely; also, i don't like that an error just ends the turn. what could we do to auto-continue on certain errors?

(Damian, 2026-12-25, after a turn ended on Meridian's raw JSON; relayed verbatim by fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu).)

## Goals

- The box of a failed turn shows a title, then the time and the model, instead of the stored text.
- **details** opens the complete stored error, with **copy** and a request ID a click copies.
- A TUI plugin words the box through `api.turnErrors.register`: title, next step while the turn is the session's newest, request ID, details, and actions. It can change the words later.
- The error toast shows the same title, and find in chat searches the title and the complete error.

## Non-goals

- Carrying on after an error. `change` and `actions` are there for it, and nothing uses them yet.
- A list of known errors in opencode. The kinds and titles live in opencode-tools (`_lib/turn-error-card`, `_lib/vibeterm-unstucker/error-family.ts`), whose route plugin registers them.
- `opencode run` and `--mini` print errors as before.

## Rationale and constraints

- A copy of the list here would differ from Vibeterm's until every machine had built it, and a title stored with the message would leave old messages raw.
- Without a plugin, or when it throws, the title is the error's first sentence, taken out of a JSON envelope.
- The plugin is asked once per box and again when an input changes, never on a repaint. A find keeps its own description per stored error.
- `sync.tsx` reconciles `message.updated` in place, so an error keeps its identity while its text changes. Card and find therefore read every field of it (`snapshot`) and compare the values.
- The complete error can hold a whole response. It is put together only when somebody opens, copies or searches it, a find first compares its rough size (`errorSize`) with its budget, and the title reads at most the first 20,000 characters.
- A plugin's `details` that throws, or is no function, falls back to the stored error or is read as text (`accept`), in the first answer and in later ones.
- `footer.time` shows the time on a failed turn unless tui.json sets it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `d4830bb835` | 2026-12-25 | The box, its details and the plugin hook | `TurnError` in `packages/tui/src/routes/session/index.tsx`, `packages/tui/src/plugin/turn-errors.ts`, `TuiTurnErrorsApi` in `packages/plugin/src/tui.ts` |
| `719efa3b94` | 2026-12-28 | The box itself is `ErrorBox`, which a prompt that was not sent uses too | `ErrorBox` in `packages/tui/src/routes/session/index.tsx` |

## Verification

- [2026-12-28](../sessions/2026-12-28-refused-prompt-in-chat.md#verification): its tests, the tests around it, types, and a real tab.

## Timeline

- 2026-12-25 [`ses_d53094934ffelXtLzkvjBJnk5j`](../sessions/2026-12-25-turn-error-card.md) - initial build.
- 2026-12-28 [`ses_d447e4b30ffeFTfT1bGTN6ZwN7`](../sessions/2026-12-28-refused-prompt-in-chat.md) - committed as `d4830bb835` and tested.

## Current maintenance notes

- An upstream change to the error box in `AssistantMessage` belongs in `TurnError`.
