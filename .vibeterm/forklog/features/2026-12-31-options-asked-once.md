# An open session asks for its options only when one may have changed

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `options-asked-once` (on `de8c800ac8`)
- First local commit: `7c0ca77abb`
- Current local commit(s): `7c0ca77abb`
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Upstream: nothing to file. The session options and the per-session auto-switch exist only in this fork.

## Release note

- An open tab uses less processor time while the AI works: it no longer reads the advanced options again at every step.

## Original request

The m4max cost coordinator [`ses_da82d52cfffeNfgRENYutNhXxD`](https://portal.vibeterm.m1pro.ts.nowaker.net/session/ses_da82d52cfffeNfgRENYutNhXxD), 2026-12-31:

> please measure the CPU of ONE such read on mini [...] If it is 0.1 s or more, build the fix: a tab keeps the answer instead of asking the same again, and a changed option must still take effect at once.

## Rationale and constraints

- One read costs 297 ms of CPU on mini (median of ten, scratch database, real settings). The open tabs there asked at most 16.6 times a minute.
- Cause: each `session.updated` fetches the auto-switch status, which puts a new object in the store. `on(() => status?.revision)` runs again for a new object even if the number is the same.
- An open session now reads its options at its start, when the advanced options are opened, after a save, and when one of these values changes: what is saved under `metadata.vibeterm`, and the auto-switch revision, preference and state with those of the automatic return.
- Under `metadata.vibeterm` the records of a running turn are left out by name (`NoOption`). A new key counts as an option until it is named there: that costs a read too many, never a stale option.
- An option another program saves straight into the row shows with the next update of the row, as before.
- What the prompt line shows of Vibeterm's settings and doesn't come with the auto-switch state, such as the default behind a session's own choice, is read again only at one of those moments. Opening the advanced options always reads it.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `7c0ca77abb` | 2026-12-31 | values compared instead of objects | `savedOptions` and `switchValues` in `packages/tui/src/component/prompt/index.tsx`, `savedOptionValues` in `prompt-options.ts` |

## Verification

- `packages/tui/test/routes/session/auto-switch.test.tsx`: updates that change no option cause no read; a saved priority, a changed rule, a new revision and a removed priority cause one each. It fails without the change and without either half of it.
- A real OpenCode in a terminal with a plugin that counts the reads, one turn with six bash calls: 10 reads in the session before, 1 after (one run each, Linux).
- All of `packages/tui`, on a desktop at load 80: 2480 pass, 3 fail at their limit of 5 s (one in `clipboard.test.ts`, two in `app-lifecycle.test.tsx`). Alone the three pass, 3 of 3 with the change and 2 of 2 without. Both files are green with a limit of 60 s.
- `packages/opencode/test/cli/tui`: 100 pass, 0 fail. On Linux only.

## Timeline

- 2026-12-31 [`ses_d44198eccffeHD7UZV7P2p4dkU`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d44198eccffeHD7UZV7P2p4dkU) - introduced.
