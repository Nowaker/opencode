# An early request whose caller has hung up is dropped

## Identity

- Workday: 2027-01-01
- Session: `ses_d68025cadffeGgP6I9MAZi391s`
- Agent/platform: Sisyphus - ultraworker / macOS (mini), tested on the desktop
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `early-requests-2`
- Upstream base: `f5019b302d` (upstream `v1`)
- Source result commit(s): `370ac08452`
- Forklog commit: this file's introducing commit

## User requests

None from a person. Found by `ses_d696c6f99ffegsLItLaj4RfyVS` in review. `ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2027-01-02:

> Please take that as one small commit on 03e522eab3: a held request or websocket leaves the line on close, and is checked once more when handed over.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [First request answered](../features/2026-12-31-first-request-answered.md) | changed | `httpapi-listen.test.ts` |

## Verification

- The new case fails without the change: the listener can't be stopped. `httpapi-listen.test.ts` passes whole, 14, three times. Types of `packages/opencode` clean.
- An abandoned POST created no session, with and without a body.

## Build and install

- Not installed yet.

## Commit provenance

- Required trailer: `AI-Session-ID: ses_d68025cadffeGgP6I9MAZi391s`
