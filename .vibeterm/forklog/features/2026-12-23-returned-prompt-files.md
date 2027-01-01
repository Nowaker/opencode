# A returned prompt keeps its files, their labels and the caret in place

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `returned-prompt-followups` (on `9a2637208f`), `returned-mentions` (on `e351c93275`)
- First local commit: `f6ff28cd01`
- Current local commit(s): `f6ff28cd01`, `0c1abc39cf`, `fddc598d71`, `b6fcb89a5a`, `2d54a5bb11`, `b74f2e4600`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: not checked

## Original request

TBD - no request of the user names this. It came out of the reviews of bringing a prompt back into the prompt box with [Unqueue](./2026-10-10-tui-unqueue-prompt.md), [Revert](./2026-10-10-tui-revert-messages.md) or `/fork`.

## Release note

- `/fork` shows file names for prompts that are only files.
- Prompts taken back into the prompt box keep the caret, file labels and mentioned images in place, also after a tab.
- An agent you mentioned with `@` is still mentioned when the prompt comes back, and files, agents and the caret stay in place after `/editor`.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `f6ff28cd01` | 2026-12-23 | The caret counts label digits that a renumbering added | `packages/tui/src/prompt/merge.ts`; `packages/tui/src/component/prompt/index.tsx` |
| `0c1abc39cf` | 2026-12-23 | A mentioned image keeps the label it was mentioned by | `packages/opencode/src/session/prompt.ts` |
| `fddc598d71` | 2026-12-23 | A returned file's label is looked up in the text | `packages/tui/src/routes/session/revert.ts` |
| `b6fcb89a5a` | 2026-12-23 | `/fork` names the files of a prompt that is only files | `packages/tui/src/routes/session/dialog-fork-from-timeline.tsx`; `revert.ts` |
| `2d54a5bb11` | 2026-12-23 | A tab counts two cells; a label is searched from its stored position on; a mention is not found inside a longer one | `graphemeWidth` in `packages/tui/src/prompt/display.ts`; `placeOf`, `continues` in `revert.ts` |
| `b74f2e4600` | 2026-12-26 | Agents come back too; `/editor` places labels the same way; bracketed paths | `placePart`, `placeParts`, `labelOf`, `placeOf`, `continues` in `packages/tui/src/prompt/part.ts`; `messagePrompt` in `revert.ts`; `prompt.editor` in `component/prompt/index.tsx` |

- A file's stored label position goes wrong when a pasted text before it is expanded on submit, so the position is only a hint and the text decides. Two files never share one label.
- A picture from the clipboard has no file name and keeps `[Image N]`.

## Verification

- On m4max, on `9a2637208f`: `merge.test.ts`, `automatic-input-view.test.tsx` and `revert.test.ts` in `packages/tui` 29 pass; `prompt.test.ts` in `packages/opencode` 249 of 250, the other one downloads from npm and ran into its 30 s limit (fixed by `7edd3eab05`, test only, from `prompt-tests-without-npm`: the npm service that installs nothing brings that test from 17-30 s to 1-2 s). `bun typecheck` clean in both.
- The tab width was measured on OpenTUI's textarea: `a<tab>b` is four cells, `abc<tab>b` six. With the last commit, `display`, `revert`, `merge`, `automatic-input-view`, `prompt-paste` and `prompt-paste-dialog` pass (70 tests).
- `b74f2e4600`, on m4max: `revert`, `automatic-input` and everything in `test/prompt` 193 pass, `prompt-mention` and `prompt-paste` pass. Before it, the tests for agents and bracketed paths failed; the ones for `/editor` test the new function, not the command itself.
- Not yet tried in a real tab.

## Timeline

- 2026-12-23 [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - written; agents, `/editor` and bracketed paths added on 2026-12-26.
