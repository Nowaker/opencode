# A failed bash command says how it ended

## Identity

- Workday: 2026-12-28
- Session: `ses_d6257f984ffe1e43hIaaUKY5Sq`
- Agent/platform: Sisyphus - ultraworker / macOS (mini), then Linux (desktop); checked on Linux (hania-arch, z97)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `bash-exit-code`
- Upstream base: `v1.19.6`
- Source result commit(s): `f1a3064268`, `98e1827a9e`
- Forklog commit: this file's introducing commit

## User requests

The forks coordinator's request is quoted in [the feature](../features/2026-12-28-bash-exit-code.md#original-request). It also asked: "Check that nobody reads those lines as output (OMO's hooks, our own readers of <shell_metadata>). Test first, forklog entry, no build on mini."

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [The model is told how a failed bash command ended](../features/2026-12-28-bash-exit-code.md) | introduced: `f1a3064268` | `packages/opencode/test/tool/shell.test.ts` |

## Other delivered work

- `98e1827a9e`: two spawner tests waited for a file that `mv` put in place, and in an agent's shell `mv` is Vibeterm's delete guard. They were red on `dev-nowaker` too.

## Verification

- On the source before the change, the four new failure tests in `packages/opencode/test/tool/shell.test.ts` fail. With `f1a3064268`: `shell` 31 pass, `shell-background` 33, `shell-drain` 10, `shell-timeout-promotion` 1, `shell-snapshot-writer` 1, 0 fail (z97, Linux).
- `packages/core/test/effect/cross-spawn-spawner.test.ts`: 31 pass, 0 fail, three times, with `98e1827a9e`. Without `98e1827a9e` the two setsid holder tests time out in an agent's shell with and without this change.
- Not tried in an installed build.
- The type check of all packages runs in the pre-push hook of this branch.

## Build and install

- Not built or installed by this session.
