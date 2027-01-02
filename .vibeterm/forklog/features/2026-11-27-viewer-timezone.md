# Timestamps in the viewer's timezone

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `viewer-timezone`
- First local commit: `31aa8d56a5`
- Current local commit(s): `31aa8d56a5`, `7a8274056b`, `c8e5af238e`; merge `b99651797b`
- Upstream base when introduced: `006d837c50` (v1.19.5)
- Last checked against upstream: `006d837c50`

## Original request

TBD - requested through the coordinator (ses_ef8235798ffejGr4sa22eXmVNv); the TUI on a server in one timezone showed times in that server's zone instead of the zone of the device viewing it.

## Goals

- A TUI started by Vibeterm formats times, dates and "today" in the active viewer's zone and advances "today" at the viewer's midnight.
- Without a Vibeterm socket, or after 20 s without a fresh frame, it uses the process zone.

## Non-goals

- Choosing the viewer: Vibeterm (opencode-tools `viewer-timezone`, resident viewer-time-zone server) elects the active physical viewer and serves the zone.

## Rationale and constraints

- Input is a private local socket named by `VIBETERM_VIEWER_TIME_ZONE_SOCKET`, scoped to the pane from `TMUX`/`TMUX_PANE`; frames are one JSON key, at most 512 bytes, validated IANA names only (no UTC offsets).
- v2 tabs do not receive the socket.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `31aa8d56a5` | 2026-11-27 | Format timestamps in the viewer zone | `util/locale.ts`, `util/viewer-time-zone.ts` |
| `7a8274056b` | 2026-11-27 | Advance today at the viewer midnight | `util/day.ts` |
| `c8e5af238e` | 2026-11-27 | Receive the viewer zone from Vibeterm | `util/viewer-time-zone-receiver.ts`, `app.tsx` |

## Verification

- Reported by ses_de4d5cba6ffeSGbQk4mIOkkVdo: TUI suite 1007 pass / 1 skip; m2pro native Vibeterm.app 20 direct + 20 canonical; real m2pro -> hania-arch SSH attach with automatic listener startup and strict reuse (hn1127fix), zero unexpected fallback frames.
- Coordinator review of the receiver, zone and locale source.

## Timeline

| Workday | Event |
|---|---|
| 2026-11-27 | Accepted and merged as `b99651797b` |
| 2026-11-30 | In-text times: assistant/system prose, questions, notices and titles show embedded timestamps on the viewer's clock (branch `in-text-times` `3e0ddfa207`, 10 commits by [`ses_dda490044ffeGYO4QV1PjOKiK5`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_dda490044ffeGYO4QV1PjOKiK5), independently reviewed by [`ses_dd6c89043ffex2LP8NHFfH4yye`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_dd6c89043ffex2LP8NHFfH4yye)); merged as `2934425d5b`. Evidence on hania-arch: real TUI PTY witness 1/0, 109/0 broader, final 16/0 plus full TUI typecheck. Typed prompts, code, whole JSON, stored rows and exports stay raw. Companion branches: Tools `in-text-times`, Portal `feat/in-text-times`, chat bridge `main-nowaker` `02b3748`. |
| 2026-12-29 | `34422328f3` (branch `undated-times`, by [`ses_d43c188a8ffenV6GHXnJLYDvMh`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d43c188a8ffenV6GHXnJLYDvMh)): a time written without a date shows only the clock time and the zone, and its click no longer names a date, a UTC instant or how long ago. It used to take the UTC date of its message, which is wrong for `until 04:00Z` written in the evening. The message's date still picks the zone's offset of that day. The same rule as Portal's #1175. `8b84bfd50f`, test only: tests no longer inherit `VIBETERM_VIEWER_TIME_ZONE_SOCKET` from the tab they run in (`packages/tui/test/preload.ts`). `c20b391250`, docs: `tui.mdx` says that without a date only a time ending in `Z` is converted, and that the clock time can be an hour off around a clock change. `758c24d605`, test only: `in-text-time-runtime.test.ts` expects no date and no UTC instant where none was written. |
