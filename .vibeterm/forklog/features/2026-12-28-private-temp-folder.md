# Temporary files go to $TMPDIR, on every machine

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `temp-files-rule`
- First local commit: `d0eee4e9a4`
- Current local commit(s): `d0eee4e9a4`, `38f01c043d`, `3ff735c560`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: TBD

## Original request

> improve "GLOBALLY - everything that contributes to what ends up in the ai api call - so ai knows where to put what it currently puts in those undesired directories, + what env vars and cwds to set"

Damian approved the rule on 2026-12-28 (`qst_2ba0648fa001XMjM10m7gOoIhE`).

## Goals

- The bash tool's description states the rule once: `$TMPDIR` on every machine, never `/tmp`, `/var/tmp` or `/var/lib/scratch`.
- On Linux an OpenCode started without a TMPDIR, or with one of those three, uses `~/.cache/vibeterm-tmp` (0700), and so does everything it starts. Root uses `/run/vibeterm-tmp`.

## Non-goals

- macOS: its per-user temporary folder stays.
- Vibeterm's tabs already set `<project>/.vibeterm/tmp`; nothing changes for them.

## Rationale and constraints

- On some Linux machines `/var/tmp` and `/var/lib/scratch` lie on an unencrypted disk.
- The old sentence called the folder a place "outside the workspace", although it is inside the project in every Vibeterm tab.
- `process.env.TMPDIR` is set in `global.ts`, not per command, so plugins, language servers, `!` commands and terminals get it too.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `d0eee4e9a4` | 2026-12-27 | the rule in the tool's description; a private folder without a TMPDIR of its own | `tool/shell/shell.txt`; `tmpRoot` in `packages/core/src/global-path.ts`; `TMPDIR` in `packages/core/src/global.ts` |
| `38f01c043d` | 2026-12-27 | the suites' scratch goes there too when started inside a repository; it went to `/var/tmp` | `packages/core/test/preload.ts`; `packages/opencode/test/lib/temp-outside-repository.ts` |
| `3ff735c560` | 2026-12-29 | the description says that what nobody uses there for 3 days may be deleted | `tool/shell/shell.txt` |

## Verification

- `packages/core/test/global.test.ts` - 3 pass, one of them new. Typecheck passes in `core` and `opencode`.

## Timeline

- 2026-12-27 `ses_d456dfaf6ffeTK9r6PMml2COry` - introduced.

## Current maintenance notes

- `_lib/data-dir/home-temp.ts` in opencode-tools names the same folder. Change both together.
