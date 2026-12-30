# A command ended by a signal keeps its last output

## Identity

- Workday: 2026-12-29
- Session: `ses_d6257f984ffe1e43hIaaUKY5Sq`
- Agent/platform: Sisyphus - ultraworker / Linux (desktop), checked on Linux (z97)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `signal-keeps-output`, on `b10e52f0ba` of `bash-exit-code`
- Upstream base: `v1.19.6`
- Source result commit(s): `9befeb36d4`
- Forklog commit: this file's introducing commit

## User requests

`ses_d696b412cffeV0bHMa497ubl9G`, 2026-12-29, after `ses_d695bbd88ffe` found the cause:

> a command that a signal ends can lose its last output; the result then says "(no output)". Seen once in GitHub run d63b-two-1: packages/opencode/test/tool/shell.test.ts, "echo seen; kill -TERM $$", red once, green on the second attempt.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [The model is told how a failed bash command ended](../features/2026-12-28-bash-exit-code.md) | fixed: `9befeb36d4` | `packages/opencode/test/tool/shell-drain.test.ts` |

A side effect: the background job of such a command now counts as `completed`, as it does for any exit code. Its exit notice still says `failed`.

## Verification

- z97, Linux: the two new tests in `shell-drain.test.ts` fail three times out of three on the source of `b10e52f0ba`. With `9befeb36d4`, `shell-drain` 12 pass and `shell` 31 pass, five times each; `shell-background` 33, `shell-timeout-promotion` 1, `shell-snapshot-writer` 1 pass; 0 fail. `packages/opencode` type checks.
- Not tried in an installed build.

## Build and install

- Not built or installed by this session.
