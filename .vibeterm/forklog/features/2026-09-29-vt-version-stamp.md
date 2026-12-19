# Tracked build script and vt version stamp

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `vt-version-stamp`
- First local commit: `8bfa57bb26`
- Current local commit(s): `8bfa57bb26`
- V2 installer extension: `ee1e5815cf`; see [guarded v2 foundation](./2026-11-10-v2-foundation.md).
- Upstream base when introduced: `2406400f0a` (upstream `dev`, contains `v1.18.32`)
- Last checked against upstream: `006d837c50` (upstream `v1`, contains `v1.19.5`)

## Original request

Spawned as track C by coordinator `ses_f0fb0c406ffewPrI2P1ighbjaX`. From the
brief:

> The canonical build script is `~/projekty/webapps/opencode-build/build.sh`,
> which lives in no repository. Move it into the fork, committed on
> `dev-nowaker` [...] Change the version stamp. It is NOT +1 patch, and it is
> NOT the bare upstream release. It becomes `<base>-vt-<seq>-<sha>` [...] The
> point: a real upstream release on the system (1.18.34) is then detectable as
> newer than the vt build's base (1.18.33).

## Goals

- The build/install script is versioned with the fork at `.vibeterm/build.sh`;
  `~/projekty/webapps/opencode-build/build.sh` stays a working entry point.
- `opencode --version` of a fork build prints `<base>-vt-<seq>-<sha>`, e.g.
  `1.18.32-vt-48-2406400f0a`.
- Plugin loading, config-directory dependency installs and the upgrade check
  behave exactly as they did with the bare release stamp.

## Non-goals

- No change to where the binary installs or to the mv+cp inode swap.
- Reintegrating onto a newer upstream is a separate updater action.

## Rationale and constraints

- The bare release stamp made every fork build indistinguishable from that
  release; tooling could not tell an upstream release on the system apart
  from, or newer than, the fork.
- `base`: newest release HEAD contains (highest `vX.Y.Z` whose release
  commit's parent is an ancestor), never a v2 tag cut from another line.
  `seq`: `git rev-list --count $(git merge-base HEAD github/v1)..HEAD`
  (`github/dev` until 2026-10-11, when upstream `dev` became the v2 line).
  `sha`: first 10 hex chars of that merge-base.
- The stamp must not start with `0.0.0-`: the Script module would then infer
  a preview channel instead of `latest`.
- The stamp is a semver prerelease of `base`. No registry publishes it, and
  `semver.satisfies("1.18.32-vt-...", ">=1.0.0")` is false, so registry pins
  and ranges must use the base.
- The opencode-tools parser (`_lib/opencode-binary/vt-version.ts`) matches
  `^(\d+)\.(\d+)\.(\d+)-vt-(\d+)-([0-9a-f]{10})$`; `baseVersion` strips the
  same suffix and nothing looser.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `8bfa57bb26` | 2026-09-29 | Track the build script; vt stamp; `--print-version` | `.vibeterm/build.sh` `detect_version` |
| `8bfa57bb26` | 2026-09-29 | `InstallationBaseVersion` for the plugin pin, `engines.opencode` check and upgrade check | `packages/core/src/installation/version.ts` `baseVersion`; `packages/opencode/src/config/config.ts`, `config/tui.ts`, `plugin/loader.ts`, `cli/upgrade.ts`, `cli/cmd/upgrade.ts` |
| `b07638b10f` | 2026-10-11 | `seq`/`sha` against `<tag remote>/v1`, since upstream `dev` became the v2 line | `.vibeterm/build.sh` `UPSTREAM_REF` |
| `f0df2fa2f1` | 2026-10-11 | `InstallationBaseVersion` for v1.19.0's `/update` check and the OpenCode 2 restore pins | `packages/opencode/src/cli/cmd/tui.ts` updater `check`; `packages/opencode/src/installation/index.ts` `MAJOR_INSTALL` |

Consumers deliberately left on the full stamp: every `User-Agent`, TUI
sidebar/debug/error display, `/global/health`, OTLP `serviceVersion`, MCP and
ACP client info, the session `version` field, and the CLI daemon registry
(equality with itself).

## Verification

- `bun test test/installation-version.test.ts` (packages/core) - 3 pass.
- `bun run typecheck` in packages/core, packages/opencode, packages/tui - exit 0.
- `bun test test/plugin test/config` (packages/opencode) - 435 pass / 5 fail;
  the same 5 fail on `d1d03f9ef4` without this change.
- `.vibeterm/build.sh --print-version` on `d1d03f9ef4` - `1.18.32-vt-48-2406400f0a`,
  matching the hand-computed merge-base and count.
- Build and installed-binary checks: see the linked session record.

## Timeline

- 2026-12-18 [Atomic native installer publication](../sessions/2026-12-18-native-install-atomic.md): the v1 and v2 wrappers replace the old `mv` and direct `cp` with a locked private stage, exclusive rollback link and atomic publication. Install paths and version-stamp generation stay unchanged.

- 2026-11-10 [session record](../sessions/2026-11-10-v2-foundation.md), [ses_e3832b1b0ffe6q98OeUzhgqhjQ](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e3832b1b0ffe6q98OeUzhgqhjQ): `--v2` builds the pinned checkout, stamps from stable v2 tags and `github/dev`, and installs only `opencode2` under isolated runtime paths. Shell tests and the desktop build pass; m4max's later build is coordinator-owned while offline.

- 2026-10-06 [`ses_eeda1d251ffel81U5Y42j4kb33`](../sessions/fork-audit.md) -
  verify base-release parsing and tracked build CLI surfaces; distinguish the
  stamp from a full artifact fingerprint in the linked inventory.

- 2026-09-29 [`ses_f0fa472b3ffewPFKUIOfLnesvB`](../sessions/2026-09-29-vt-version-stamp.md) -
  initial build. Evidence: `8bfa57bb26`.
- 2026-09-30 [`ses_f0f108c6dffeMymgpAsLy9LESM`](../sessions/2026-09-30-upstream-1.18.33.md) -
  rebased onto upstream `dev` `2fa3363c92` (contains `v1.18.33`); `e469ed80f8`
  makes `build.sh` install beside the primary checkout on either host and fall
  back to an `upstream` tag remote. Evidence: both hosts build and report
  `1.18.33-vt-52-2fa3363c92`.
- 2026-10-04 [`ses_ef81db9cdffe5vRz7Y2HqCmvNs`](../sessions/2026-10-04-upstream-1.18.34.md) -
  rebased unchanged onto upstream `dev`
  `907b3bc518` (contains `v1.18.34`). Evidence: both hosts build
  `1.18.34-vt-61-907b3bc518`; upstream's darwin ad-hoc re-sign in `build.ts`
  runs under `--single` and the macOS binary passes `codesign -v`.
- 2026-10-11 [`ses_ed5f9f826ffeno6fI51rL96d5Q`](../sessions/2026-10-11-upstream-v1-19.md) -
  rebased onto upstream `v1` `dfb56f76c7` (`v1.19.0`); upstream `dev` is now the
  v2 line, so `build.sh` takes `seq`/`sha` against `<tag remote>/v1`
  (`b07638b10f` on the old base), the startup check's conflict was resolved
  onto v1's `/update` flow with `InstallationBaseVersion`, and the new
  `/update` check and OpenCode 2 restore pins use it too (`f0df2fa2f1`).
  Evidence: both hosts build `1.19.0-vt-<seq>-dfb56f76c7`.
- 2026-11-01 [`ses_e6683c468ffewy5J1dk7eU3NGi`](../sessions/2026-11-01-upstream-1.19.5.md) -
  upstream's new `Installation.latest()` (#54904) compares and returns `InstallationBaseVersion`, so a `-vt-` stamp is not offered its own base release; `/update` keeps the base as `current`. Bumps now merge `github/v1`, so the merge-base stays on the `v1` line. Evidence: `--print-version` `1.19.5-vt-386-006d837c50`; both hosts installed it.

## Current maintenance notes

- Every new `InstallationVersion` consumer that talks to a registry, a semver
  range or an "is this the latest release" check must use
  `InstallationBaseVersion` instead.
- `OPENCODE_UPSTREAM_REF` chooses the merge-base ref. V1 defaults to `<OPENCODE_TAG_REMOTE>/v1`; `--v2` defaults to `<OPENCODE_TAG_REMOTE>/dev`. Keep each mode on its own upstream line.

### Upstream integration checklist

- Locate each stable seam in the new upstream tree.
- `rg -n 'InstallationVersion' packages` and classify new consumers.
- Confirm `packages/script/src/index.ts` still infers channel `latest` for a
  non-`0.0.0-` `OPENCODE_VERSION`.
- Build through `.vibeterm/build.sh` and check `--version` prints the new base
  and a `seq` equal to the fork commit count.
- Confirm protected services kept the same PID and start timestamp.
- Link a new timeline row to the current session record.
- Update `Last checked against upstream`.
