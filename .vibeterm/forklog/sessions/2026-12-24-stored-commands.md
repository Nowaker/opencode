# Stored commands wait until a step answers them

## Identity

- Workday: 2026-12-24
- Session: [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu)
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-6` / darwin (mini)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `next-version-1224`, on `c03214b76b`
- Upstream base: `f5019b302d`
- Forklog commit: this file's introducing commit

## Goals

- Land the stored-command fix with its Stop tests and one test adapted to the new activity recorder.

## Features touched

| Feature | Commits here | Reviewed as |
|---|---|---|
| [Stored commands wait](../features/2026-12-23-stored-tasks-wait.md) | merge `6a99d6de60`, `c0556719df` | `4aea99ab4d`, `5cc2770c99` |
| Activity recording, test only | `7e8bc0a081` | the same, read by the coordinator |
| [Instant prompt](../features/2026-10-06-tui-instant-prompt.md) | record of `1fb843478b` and `cd20699edb` | already in the fork |
| [Park without a routable account](../features/2026-11-16-park-no-routable-account.md) | record of `14da61dbad` | already in the fork |

## Verification

- The source is the reviewed merge unchanged: `git diff 9c52bfb5b9 c0556719df` shows only `native-activity-runtime.test.ts`.

## Build and install

- `e1a8480d1c` was pushed at 17:27Z and installed on m4max only, as `1.19.6-vt-1387-f5019b302d`. The trial there found the fault described in the feature record; m4max went back to `vt-1354` at 17:44Z, and `3efec95ac5` reverted the source. `b4a2565322` brought it back with the fixes `f5e38ee502`, `d0f1d55cf2` and `0af06812b1`, not built when this was written.
