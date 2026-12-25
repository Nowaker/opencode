# build.sh builds one target from committed source without installing it

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `fork-builder-review/target-native-deps`, merged as `431b00faca`; `TBD` for the first two commits
- First local commit: `e69afdeffe`
- Current local commit(s): `e69afdeffe`, `97af98800e`, `678e478a7d`, `519ade123e`, `051c508ea0`, `62f18e1793`
- Upstream base when introduced: `006d837c50` (upstream `v1`, `v1.19.5`)
- Last checked against upstream: TBD

## Original request

TBD - the prompt was not looked up for this record. Reconstructed goal: one machine builds OpenCode v1 for the others, for macOS arm64 and Linux x64, without touching its own source, install or uploads.

## Goals

- `.vibeterm/build.sh --build-only --target <darwin-arm64|linux-x64> --output-dir <new-directory>` leaves exactly one file, `<new-directory>/opencode`, or nothing.
- The build uses the committed `HEAD`. Uncommitted and untracked files neither change it nor are changed by it.
- The binary carries the native packages the workspace lock names for that target, and no others.

## Non-goals

- No install, release or upload. The binary has to be checked on the system it is for.
- No v2 target: `--build-only` refuses `--v2`, `--print-version` and `OPENCODE_INSTALL`.
- `--single` and the full multi-target build keep their way of installing native packages.

## Rationale and constraints

- opencode-tools' artifact builder runs this command (`_lib/vibeterm-forks/artifact-build-job-recipe.ts`), so version stamping and the retry-header cap stay in `build.sh`.
- The source is checked out into a private scratch repository that borrows the objects of the real one, with its own Bun cache and a frozen install. The retry-header patch is applied there.
- The output directory must not exist and must lie outside the source, install and build paths. It appears in one exclusive rename, so an existing directory is never replaced.
- Sentry's build plugin is off, and only `VITE_OPENCODE_*` and `VITE_DISABLE_DEBUG_BAR` reach the web app, so no telemetry address or upload credential ends up in the binary.
- The version stamp needs a freshly fetched upstream `v1` branch. Without one the build stops and names the overrides. An exact release tag, `OPENCODE_VERSION` and `OPENCODE_UPSTREAM_REF` still work.
- `v1` and the tags are fetched separately, because git fails the whole fetch when one tag moved upstream, as `v2.6.7` did. A moved tag keeps its local commit and is never forced. Any other failed tag fetch stops a fork stamp, because the newest release may be missing.
- Scratch left by a killed build is removed by the next one only when its lease is free and its process group is gone, or when it comes from an earlier boot of the same Mac and volume. Anything it cannot prove abandoned stays.
- The three native packages (OpenTUI core, Parcel watcher, fff) are installed separately from the lock's own entries, with their integrity hashes and an empty cache, so a wrong tarball fails. Each version comes from the parent package's locked `optionalDependencies`, and a parent locked at two versions is refused.
- The host's copies are moved to `packages/opencode/dist-target-native` and put back after the compile, on an error and on SIGINT or SIGTERM. If a killed build left that directory, the next one refuses and says how to restore it, instead of taking the target's packages for the host's.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `e69afdeffe` | 2026-12-17 | `--build-only`, one explicit target, private checkout, no telemetry, exclusive publish | `--build-only` branches and `publish_stage` in `.vibeterm/build.sh`; `explicitTarget` in `packages/opencode/script/build.ts`; `OPENCODE_STAGING_BUILD` in `packages/app/vite.config.ts` |
| `97af98800e` | 2026-12-18 | Leases for scratch, removal of abandoned scratch, a proven `v1` base for the stamp, output paths compared by file identity | `.vibeterm/build-stage-scratch.py`; `detect_version` in `.vibeterm/build.sh` |
| `678e478a7d` | 2026-12-18 | Test fix: `e69afdeffe`'s fixture failed the package typecheck (TS2769), and the pre-push hook refused every `dev-nowaker` push | `packages/opencode/test/fixture/target-build.test.ts` |
| `519ade123e` | 2026-12-18 | Only the target's locked native packages, in a separate frozen install | `installTargetNative` in `packages/opencode/script/target-native.ts` |
| `051c508ea0` | 2026-12-19 | The host's native packages come back after the compile, so a repeated build of one target no longer fails with ENOTEMPTY or ENOTDIR | `restore` in `target-native.ts` |
| `62f18e1793` | 2026-12-19 | Restore on SIGINT and SIGTERM; refuse a stage left by a killed build | `interrupted` and the `dist-target-native` stage in `target-native.ts` |
| `961e0d8490` | 2026-12-24 | A tag moved upstream no longer blocks the fork stamp | `detect_version` in `.vibeterm/build.sh` |

## Verification

The commits up to `62f18e1793` state no test results. For `961e0d8490`, all of `.vibeterm/build.test.sh` passed on macOS (m2pro), and its new case failed without the fix. The tests they add:

- `.vibeterm/build.test.sh`: the `--build-only` cases for options, source state, patch changes, SIGKILL, leases, prior boots and version stamps, a moved tag included.
- `packages/opencode/test/fixture/target-build.test.ts`: exact native packages, repeated builds, restore on success, error and signal, a tampered tarball, a killed build. It runs on Linux only and says so elsewhere. It does not cover macOS signing.
- `packages/app/src/staged-bundle.test.ts`: the web bundle without Sentry settings.

## Timeline

- 2026-12-17 to 2026-12-19 [`ses_d922831f2ffe4BWvYBNEomy1aK`](https://portal.vibeterm.m1pro.ts.nowaker.net/session/ses_d922831f2ffe4BWvYBNEomy1aK) - introduced and hardened. `e69afdeffe` and `97af98800e` carry a review trailer for `ses_ef8235798ffejGr4sa22eXmVNv`.
- 2026-12-18 [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv) - fixture typecheck (`678e478a7d`).
- 2026-12-24 [`ses_d8364b730ffe2xuuSleKn2rg0g`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d8364b730ffe2xuuSleKn2rg0g) - moved tags (`961e0d8490`).

## Current maintenance notes

- `--build-only` checks for the retry-header cap but does not run the v1 database guard gate. That gate belongs to an install.
- The stage and `node_modules` must share a filesystem, because packages are moved by rename.
- `target-native.ts` accepts only lockfile version 1 with config version 1. A Bun bump that changes `bun.lock` needs it updated.
- A new native dependency has to be added to `parents` in `target-native.ts`, or the target binary is built without it.
- Installing a finished binary is separate: [atomic native installer publication](../sessions/2026-12-18-native-install-atomic.md).
