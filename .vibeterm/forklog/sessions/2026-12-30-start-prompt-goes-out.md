# The text given with --prompt goes out once, where it was meant to

## Identity

- Workday: 2026-12-30
- Session: `ses_d68025cadffeGgP6I9MAZi391s`
- Agent/platform: Sisyphus - ultraworker / macOS (mini), edited and tested on macOS (m2pro) and in GitHub Actions (Linux)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `startup-prompt-sent`, on `9d54ab71f0`
- Upstream base: `v1.19.6`
- Source result commit(s): `8bbd660777`, `2bc556cd24`, `bec46cf1d6`, `f71190c592`, `7135052677`, `460c119544`, `8e18357204`, `14c5fe791d`, `ed794d2a3f`
- Forklog commit: this file's introducing commit

## User requests

`ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2026-12-30:

> WANTED: a red test that holds submit back at that moment, then: sent only once submit has accepted it, tried again when the reason has gone, never sent twice, and not sent at all once the person has edited the text or another prompt was sent in that tab.

And on a tab started with a session and `--prompt`:

> (a) In any case it must NOT go out later on the home screen: that sends an old text into a new session. (b) Sending it in the session it was started with: YES, but only if you show that it can't go out twice.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [The text given with --prompt goes out once](../features/2026-12-30-start-prompt-goes-out.md) | introduced | `packages/tui/test/routes/home-startup-prompt.test.tsx` |

## What the reported failure was

`startup-title.test.ts` had failed in GitHub run 52753644850 with the text in the box and no reply. Most likely nothing was stuck there: its 30 seconds count from the launch. In 12 rounds with 8 to 14 busy loops on 4 cores, the box came after 24 to 39 s and the reply 5 to 9 s later. In four of them the screen at 30 s looked just like the failure.

The faults fixed here were found by reading and by tests. `ses_d44198eccffeHD7UZV7P2p4dkU` showed in a real terminal that Ctrl+N and the up arrow sent the text again without an Enter.

## Verification

- GitHub, on `8e18357204`: types of plugin, tui and opencode clean; `test/routes`, `test/prompt` and six more files of `packages/tui` 1122 pass, 0 fail, with `VIBETERM_BOUND_OFFSCREEN_HISTORY` 0 and 1; `startup-title` passes. On the source of `9d54ab71f0`, 18 of the 19 tests in `home-startup-prompt.test.tsx` fail; the other one checks that a failed fork sends nothing.
- m2pro, on `ed794d2a3f`: `home-startup-prompt` 22 pass, three times; 325 pass in it and the neighbouring files, history 0 and 1; `startup-title` passes; types of tui clean.
- `startup-title` presses Ctrl+N and the up arrow in a real terminal. On the source of `9d54ab71f0` the text goes out by itself there, two times out of two.
- An outside review read `9d54ab71f0..ed794d2a3f` in three rounds, the last one without findings that block.

## Build and install

- Not built or installed by this session.

## Unknowns and blocked verification

- The complete suite on `ed794d2a3f` was still running when this was written.
- After Restart on the crash screen, plugins did not load again in the test rig. Older than this branch; looked into separately.
- Three tests in `prompt-startup-draft.test.ts` fail when `home-layout`, `app-lifecycle` and `prompt/history` run before them in one process, on `9d54ab71f0` too.
