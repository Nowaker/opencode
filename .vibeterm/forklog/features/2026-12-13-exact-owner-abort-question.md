# Exact-owner abort and question routes

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `exact-owner-qa` (hania-arch worktree `.vibeterm/worktrees/exact-owner-qa`)
- First local commit: `7ac76924f4` (re-signed at integration; worker original `3624f31977`)
- Current local commit(s): `7ac76924f4`..`a3daabf606` (3 commits)
- Upstream base when introduced: `dev-nowaker` `af9f623143`, replayed onto `6a4ebb1155`
- Last checked against upstream: `6a4ebb1155` (dev-nowaker)

## Original request

The machine-return-safety lane, sub-coordinator [`ses_d9d5eb938ffeZRPCq6IVCRJik2`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d9d5eb938ffeZRPCq6IVCRJik2), with worker [`ses_d9609b4a0ffeoOpyXdBu9OahYr`](https://portal.vibeterm.m1pro.ts.nowaker.net/session/ses_d9609b4a0ffeoOpyXdBu9OahYr) ("Remote owner dispatch: exact turn and question targeting"): Vibeterm must abort one exact turn and reply to or reject one exact native question on the process that owns the session, never on whichever process happens to serve the request. The prompt text itself is TBD here; see those sessions.

## Goals

- Abort targets one exact run on its owning process; a request that names a run the owner no longer holds is refused, not applied to a newer run.
- Question reply and reject target one exact pending question on its owner.
- The OpenAPI document and generated JS SDK require the request bodies for these writes, including the named `exactAbort` POST body.

## Non-goals

- No change to ordinary abort or question routes.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `7ac76924f4` | 2026-12-13 | Bind exact abort and question control to the owner | `src/session/exact-owner-fence.ts`, `src/effect/runner.ts`, `src/session/run-state.ts`, `src/question/index.ts`, httpapi `groups/` and `handlers/` for session and question, `middleware/workspace-routing.ts` |
| `e4bade965f` | 2026-12-13 | Required OpenAPI bodies for exact owner SDK writes | `packages/sdk/openapi.json`, `packages/sdk/js/src/v2/gen/` |
| `a3daabf606` | 2026-12-13 | Named exact-abort SDK payload and its regression | `packages/sdk/js/src/v2/gen/sdk.gen.ts`, `test/server/httpapi-exact-abort.test.ts` |

## Verification

- Worker-reported, hania-arch, approved tree `29c1791e9d46188a936002e6f7fe404caca820b7`: seven runtime test files 129 pass / 0 fail.
- Worker-reported, nwkr-mini run `da5204bf3…qwu9YjNr`: `tsgo` exit 0 (hania's own `tsgo` stopped for memory, exit 75).
- Independent review by the lane (`bg_5750bd9d`, run `e1116c9a`): final APPROVE.
- Integration: pins verified on m4max (commit `99e420c8f4`, tree `29c1791e9d`, three `G` signatures). The replay onto `6a4ebb1155` is patch-identical with no hand resolution; `src/session/prompt.ts` merged automatically, and `dev-nowaker`'s only change there (`canInheritPauseChange` and pause inheritance) does not touch the `tracked`, `pickUp` or `runLoop` signatures this feature changes.
- Manual surface: not exercised at integration.

## Timeline

- 2026-12-13 lane `ses_d9d5eb938ffe` - built and reviewed on hania-arch and m1pro.
- 2026-12-13 [`ses_ef8235798ffejGr4sa22eXmVNv`](../sessions/2026-12-13-fork-coordinator-takeover-integrations.md) - integrated into `dev-nowaker` on both remotes.

## Current maintenance notes

- Upstream generator note: pinned hey-api 0.90.10's flat signature reads each child schema's `required` list instead of the enclosing one; the regenerated SDK here was checked to change only the exact routes and their components.
- Consumer: Tools checkpoint `72f24f93ffd5a9b77ccda2c45c3411b41f8c57b2` lands only after this is installed.
