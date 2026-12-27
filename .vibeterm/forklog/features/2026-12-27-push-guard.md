# A push runs Vibeterm's push guard first

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/vibeterm-push-guard`
- First local commit: `9a7aadd299`
- Current local commit(s): `9a7aadd299`
- Upstream base when introduced: `v1.19.6`
- Last checked against upstream: `v1.19.6`

## Original request

From the setup & doctor coordinator, `ses_f018f02fdffeRMgHyFr1qOP8YU`:

> opencode and oc-codex-multi-auth: our hook called from their own .husky/pre-push.

## Goals

- A push of an unsigned commit to `dev-nowaker`, or any push to it during a landing hold, is refused before the typecheck starts.
- A clone on a machine without Vibeterm behaves as before.

## Non-goals

- Replacing husky or its hooks path, which `bun install` sets again.

## Rationale and constraints

- Husky sets `core.hooksPath`, so Vibeterm's hooks directory cannot be used here.
- The hook finds the guard through the local git config `vibeterm.pushGuard`, because opencode-tools sits in a different place on each machine. Vibeterm's setup sets the key once the hook asks for it.
- A worktree without `.husky/_` (no install ran in it) runs no hooks at all, this one included.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `9a7aadd299` | 2026-12-27 | the hook runs the configured guard with git's arguments and stdin | `.husky/pre-push`, right after `set -e` |

## Verification

- Real pushes to a scratch origin through husky's files and this hook, the version check and typecheck replaced by stand-ins: with a hold, `dev-nowaker` refused before the typecheck, a feature branch and a session that may pass went through; without the config key, pushed as before.

## Timeline

- 2026-12-27 [`ses_d4660b4c7ffe8jTUE7hcI4hN6f`](../sessions/2026-12-27-push-guard.md) - initial build. Evidence: `9a7aadd299`.

## Current maintenance notes

- `.husky/pre-push` is upstream's file: keep the guard before anything that reads stdin.
