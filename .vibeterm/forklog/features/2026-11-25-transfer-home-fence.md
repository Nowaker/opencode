# Transfer home fence

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `transfer-home-fence`
- First local commit: TBD
- Current local commit(s): `912f79ae3c`; merge `0c5c6b5e42`
- Upstream base when introduced: `006d837c50` (v1.19.5)
- Last checked against upstream: `006d837c50`

## Original request

TBD - requested through the coordinator ([`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv)) as the engine half of Vibeterm's multi-node session transfer (opencode-tools `fix/transfer-single-home`).

## Goals

- A journaled same-ID v1 transfer leaves one executable home: reopen, prompt admission, Send Now, archive/delete and approved-callback execution refuse against a staged destination or a moved source.
- An admitted local approved callback blocks the ownership change until it settles.
- `opencode --session-transfer-fence` and owner quiescence report capability 4; Vibeterm requires it before changing ownership.

## Non-goals

- Native v2 parity; compatibility with capability 3 or older owners (they refuse).

## Rationale and constraints

- Stable seams for upstream-bump audits: the `--session-transfer-fence` CLI and owner capability probes, transfer-authority storage in session metadata, typed `SessionTransferPendingError` and history conflicts at the session HTTP handlers, and the prompt path's `SqlErrorMessage` diagnostic.

## Verification

- See the [session record](../sessions/2026-11-29-transfer-home-fence.md). Approval-fixture timing is sensitive under load on both the accepted and rebased heads; no clean monolithic batch is claimed.

## Timeline

| Workday | Event |
|---|---|
| 2026-11-29 | Accepted after twelve review rounds and merged as `0c5c6b5e42` |
