# The first text of a handed-over draft is not sent before it is confirmed

## Identity

- Workday: 2026-12-26
- Session: `ses_d6dd076b5ffeeAyAwaXUKx2Iwk`
- Agent/platform: `Sisyphus - ultraworker` / `darwin`
- Repository: `vibeterm/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `hold-early-enter`, then `hold-early-enter-on-startup-prompt`, then `hold-moves-with-text` on top of it
- Upstream base: `v1.19.6`; the first branch is cut from `dev-nowaker` at `e351c93275`, the second from `startup-prompt-sent` at `f71190c592`, then moved to `ed794d2a3f`
- Source result commit(s): `7272a87dfe`, `891356683f`, `caaa941cfc`, `342ca91e58`, `426e22f1e3`, `d931db2f3d`, `2663ebc944`, `8fd8f57a0d`, `2ff8e8d43f`, `3fe4ca9c2a`, `16221c3315`, `97159689f2`; before the move to `ed794d2a3f`: `f3d221d636`, `48121287d9`, `b290a96ca9`, `b322e245a2`, `3909cb5615`, `4f4500d2cf`, `ca8403e204`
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

### On `f71190c592` (2026-12-30)

- The fault was still there, tried on desktop with a first text, an Enter and then the final text with its Enter: the instant screen refused the final text and kept the older one queued, and the loaded prompt sent the older one.
- `ef98571fa2`, desktop: types of `plugin`, `tui` and `opencode` clean; `prompt-startup-draft`, `test/instant/` and `home-startup-prompt` 186 passed, 0 failed.
- `ef98571fa2`, desktop: the whole of `packages/tui` 2424 passed, 1 skipped, 0 failed.
- A start with `--prompt` opens no channel for a draft (`classify()` in `packages/tui/src/instant/index.ts`), so the two don't meet while OpenCode loads. `home-startup-prompt.test.tsx` makes them meet: on the home screen `--prompt` is sent and the draft stays with Vibeterm, in an existing session both stay in the box and wait for an Enter.
- `awaitsCommit()` ends at the deadline through `expired`, not `finished`: the message that Vibeterm gave up is skipped for a handover that is `finished`.

### On `ed794d2a3f` (2026-12-30)

- Only `test/routes/home-startup-prompt.test.tsx` clashed; both sides had added tests and both stayed. No product code changed for it.
- What an Enter during a send counts for (`enteredMeanwhile` in `component/prompt/index.tsx`) and the hold on an unconfirmed text don't meet: a draft is refused while a send runs, and an unconfirmed text starts none.
- `dd044ee3a3`, desktop: types of `plugin`, `tui` and `opencode` clean; the whole of `packages/tui` 2434 passed, 1 skipped, 0 failed.

### After the review (2026-12-31)

- Read and cleared by the reviewer `ses_d63d4bd4cffe1wuhnRs1HsBQAu` named.
- `2ff8e8d43f`: an older text whose final one is missing or was refused is no longer offered with "press Enter to send it".
- `3fe4ca9c2a` adds the tests named as missing: Enter in the popup (`holdCommand()`), an edit while the draft goes out, the home screen, the two minutes in the loaded prompt. Each fails once the behaviour it is for is taken out.
- `3fe4ca9c2a`, desktop: types of `tui` clean; `prompt-startup-draft`, `home-startup-prompt` and `test/instant/startup-draft` 136 passed, 0 failed.
- `16221c3315`, a later commit: a first text that moves into another session, or that has something pasted to it when a permission comes, keeps its hold there, and Vibeterm gets its answer. Where the final text was refused, the line tells of the newer text also when it came without an Enter.
- `16221c3315`, desktop: types of `plugin`, `tui` and `opencode` clean; the whole of `packages/tui` 2444 passed, 1 skipped, 0 failed.
- `a5675cf8e3` was read and cleared by the reviewer `ses_d63d4bd4cffe1wuhnRs1HsBQAu` named, with three follow-ups, which `97159689f2` does: the hold goes over to a text that a turned-down prompt was put above, the text is the draft it was once it is back in its own session, and Vibeterm gets its answer while a fork's own message is in the box.
- `97159689f2`, desktop: types of `plugin`, `tui` and `opencode` clean; the whole of `packages/tui` 2451 passed, 1 skipped, 0 failed. Of its seven new tests six fail on the code before; the one for the two minutes in another session passes there too.
- `cd933b8a8e` adds two small ones after the second review: the line in another session also says that there may be a newer text, and a fork's prompt that a permission had closed answers Vibeterm's final text again. Desktop: types of `plugin`, `tui` and `opencode` clean; the whole of `packages/tui` 2452 passed, 1 skipped, 0 failed.
- `cd933b8a8e` was read and cleared by the reviewer `ses_d63d4bd4cffe1wuhnRs1HsBQAu` named. `95d8877f32` does the one thing asked for: on a row too narrow for the whole line, the one about a newer text in another session reads "Not submitted", not "Typed elsewhere". Its test fails on the code before. Desktop: `prompt-startup-draft` and `test/instant/startup-draft` 122 passed, 0 failed; types of `tui` clean.

## Build and install

- Not built and not installed by this session; it goes out with the forks coordinator's next regular build.

## Commit provenance

- Required trailer: `AI-Session-ID: ses_d6dd076b5ffeeAyAwaXUKx2Iwk`

## Unknowns and blocked verification

- Not tried in a real tab: an edit on the loading screen, then Enter in OpenCode. That needs an installed build and the loading screen's half.
