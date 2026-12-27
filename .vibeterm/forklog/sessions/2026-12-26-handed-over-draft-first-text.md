# The first text of a handed-over draft is not sent before it is confirmed

## Identity

- Workday: 2026-12-26
- Session: `ses_d6dd076b5ffeeAyAwaXUKx2Iwk`
- Agent/platform: `Sisyphus - ultraworker` / `darwin`
- Repository: `vibeterm/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `hold-early-enter`
- Upstream base: `v1.19.6`; the branch is cut from `dev-nowaker` at `e351c93275`
- Source result commit(s): `f3d221d636`, `48121287d9`, `b290a96ca9`, `b322e245a2`, `3909cb5615`, `4f4500d2cf`, `ca8403e204`
- Forklog commit: this file's introducing commit

## User requests

TBD - no single user prompt. The work follows from a review finding of the coordinators `ses_d887e9c9affebQndlW8hi6e2s4` and `ses_d63d4bd4cffe1wuhnRs1HsBQAu`: OpenCode could be shown with the text from before an edit on Vibeterm's loading screen, and an Enter right then sent it.

## Goals

- A text that Vibeterm handed over and then changed is never sent in its older form.
- An Enter that was not taken is never silent.

## Constraints and non-goals

- An Enter pressed on a text edited while OpenCode opens has to be pressed again: the final text goes over without it. A third step in the protocol could change that.
- Prompts that bring their own text, and completions, go on as before.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Instant home and session prompt](../features/2026-10-06-tui-instant-prompt.md) | changed | the commits above |

## Other delivered work

- The loading screen's half is in `opencode-tools`, branch `fix/edited-draft-before-switch`.
- `packages/web/src/content/docs/tui.mdx` describes the new messages.

## Verification

- GitHub, `be1ec4871e` ([run 52064206944](https://github.com/Nowaker/opencode/actions/runs/52064206944)): type check clean; `packages/tui` 1764 passed, 3 failed in both attempts, all in `test/component/prompt-startup-draft.test.ts` ("Enter on a first text sends nothing and says so ..."). The product did what it should: the right text was sent once and accepted. The test never answered the readback that frees the prompt.
- `487eb9aa3f` answers it. GitHub, `d52bbaea29` ([run 52072519306](https://github.com/Nowaker/opencode/actions/runs/52072519306), started by `ses_d63d4bd4cffe1wuhnRs1HsBQAu`): type check clean, `test/component/prompt-startup-draft.test.ts` 76 passed, 0 failed. Only that test file and the forklog changed since the full run on `be1ec4871e`.
- Reviewed by reading, by `ses_d63d4bd4cffe1wuhnRs1HsBQAu` and `ses_d887e9c9affebQndlW8hi6e2s4`.

## Build and install

- Not built and not installed by this session; it goes out with the forks coordinator's next regular build.

## Commit provenance

- Required trailer: `AI-Session-ID: ses_d6dd076b5ffeeAyAwaXUKx2Iwk`

## Unknowns and blocked verification

- Not tried in a real tab: an edit on the loading screen, then Enter in OpenCode. That needs an installed build and the loading screen's half.
