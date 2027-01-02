# Choose every message footer detail the same way, message ID included

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `footer-elements` (worktree off `dev-nowaker`); upstream branch `tui-footer-elements` (`3bd1b72349`, stacked on the #53195, #53654, #53639, #53848 and #53333 commits over upstream `v1` `dfb56f76c7`)
- First local commit: `1ca196f2b2`
- Current local commit(s): `1ca196f2b2`, `efc7b3db27`, `4c6be131b4`, `42ce3944c3`, `ea714f8a10`, `c6420431f8`, `29d378f2ca`, `aa38d3f5bd`
- Upstream base when introduced: `907b3bc518` (upstream `dev`, contains `v1.18.34`)
- Last checked against upstream: `dfb56f76c7` (upstream `v1`, contains `v1.19.0`)
- Upstream: PR [#53877](https://github.com/anomalyco/opencode/pull/53877), closed by opencode-agent[bot] within a minute (v1 takes critical fixes only); kept current for others. Comment on [#50891](https://github.com/anomalyco/opencode/issues/50891#issuecomment-6053344669). **Needs a v2 port later.**

## Original request

Item 24 relayed by coordinator `ses_ef8235798ffejGr4sa22eXmVNv`, quoting the
user:

> new tui option: show msgid in the footers. default false, for me all, other
> options list of elements it's being shown on (and maybe an entry for
> important ones? do we have similar switch for showing some other elements?
> generally make things consistent, so if we have important-onlt on
> time-elapsed, then we should have it on datetime-ended, and on msgid, etc. -
> apply to all these footer elements, consistenly)

Added the same evening:

> tui feature - i wanted time finished and time taken for tool calls. looks
> like not all of them get the footer. eg vtps here don't get it. i basically
> want whatever has msgid, it has submit date, and finish date, right? so that
> should be an option for all footer elements - to be included there. default
> of course false but i want to see it on all tool calls. its valuable for me
> to know how long vtps takes.

Follow-ups on 2026-10-08, after using it with every key `"all"`:

> we should only keep this info once.

> allow me to define my datetime format. and set it for me to:
> YYYY-MM-DD HH:MM:SS, defaults to be what opencode does. (continue to skip
> date if date is today)

> let's do instead: `Click to expand · 2:18 PM · 4.8s · msg_...`

> make it so active tool calls show an active timer of their run. and since
> active tool run has a start time, start datetime can already be presented
> here too, with a stopwatch ticking as it keeps running. 1s increments, no
> decimal while stopwatch running, only show first decimal after it's done
> (but not above 11m).

> should add an extra \n (unless prompt already ends with excess \n)

On 2026-10-11, looking at `Click to expand · 22:01:28 · 464ms`:

> do these dates dynamically change to YYYY-MM-DD +time after midnight? if
> so, it should be part of the feature.

On 2026-12-31, about rows whose footer had less than an answer's:

> need virtually all msgids to show provider, model, submitted time, basically all footer items. queued, inbox, whatever.

## Goals

- One `footer` object in `tui.json`, one key per detail: `agent`, `model`,
  `variant`, `time`, `duration`, `total`, `message_id`.
- Every key takes the same value: `true`/`"all"`, `false`/`"none"`,
  `"important"` (the ctrl+shift+up/down landmarks), or a list of the
  `timestamps` entry types (`user`, `assistant`, `text`, `reasoning`, `tool`,
  `error`, `compaction`), which may include `"important"`.
- `message_id` shows `msg_...` as selectable text on user, assistant and tool
  footers; default off.
- `tool` covers every tool call, whatever renders it (built-in, generic,
  plugin, MCP), from the part's own `time.start`/`time.end`.
- Unset, the transcript renders exactly as before; the older keys and the
  `/timestamps`, `/turn-times` and `/turn-durations` toggles keep working.
- Every footer detail is muted except the agent name.
- Each message ID appears once: a tool call shows its message's ID only when
  the message's own footer does not.
- `datetime_format` with `date` and `time` patterns (Day.js tokens) for
  every time the TUI writes; today's entries still show only the time;
  unset keeps the locale output.
- A block tool's expand/collapse hint and its footer share one line.
- A running tool call shows its start time and a whole-second stopwatch from
  one shared 1s clock that runs only while a call is running; a finished one
  shows tenths of a second up to 11 minutes.
- A prompt's footer sits one blank line below its text.
- Times already on screen switch to the date-and-time form at local midnight
  with nothing else re-rendering, from one shared timer.
- Every row that stands for a message takes the same details from one formatter. Prompt rows have them in the order badge, agent, model and variant, time, wait, machine, ID; an answer keeps its own, with the machine before the time. A row shows only what is known about it, never a default in its place.

## Non-goals

- No live elapsed timer on a running tool call.
- No new slash commands; the existing three toggles map onto `footer.time`
  and `footer.duration`.

## Rationale and constraints

- Before: `turn_timing.time`/`duration` were booleans, `timestamps` a type
  list, `footer_variant` a boolean, and agent, model and total had no setting.
  No message ID was shown anywhere.
- Vanilla upstream `dev` (`a697115b20`, isolated capture) footers read
  `▣  Build · QA Model · 4.4s`; tool calls, text and reasoning show no time.
- `"important"` reuses `navigationTargets(..., "landmark")`; a message-level
  entry counts when the message or any of its parts is a landmark.
- A block tool appended its time to the title, so a multi-line plugin argument
  (vtps's `prompt`) buried it at the end of the last line. The footer now gets
  its own line there and on inline rows whose arguments span lines.
- A key set in `footer` decides on every start and its toggle lasts until
  exit, as `timestamps` already did: `kv.json` usually holds a persisted
  `timestamps` value that would otherwise mask the config.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `1ca196f2b2` | 2026-10-07 | `footer` setting, value shape, legacy mapping, `message_id`, `"important"`; assistant footer drawn from one `details()` list; tui.mdx `Footer` and `Older footer settings` sections plus the missing `model_label` entry | `Footer`, `FooterValue`, `footerSelections`, `footerShows`, `footerConfigured` in `packages/tui/src/config/index.tsx`; `footer`/`toggleFooter` in `Session()` and `details()` in `AssistantMessage` in `packages/tui/src/routes/session/index.tsx`; `isLandmark` in `routes/session/navigation.ts`; `test/config.test.tsx`, `test/routes/session/navigation.test.ts` |
| `efc7b3db27` | 2026-10-07 | Variant drawn in `theme.textMuted` | `variant` entry of `details()` |
| `4c6be131b4` | 2026-10-07 | Every tool call takes `time`, `duration`, `message_id`; block tools footer on their last line; `footerBelow` for multi-line inline rows | `toolFooter`, `formatToolTimestamp`, `InlineToolRow.footerBelow`, `BlockTool` in `routes/session/index.tsx`; `test/cli/tui/inline-tool-wrap-snapshot.test.tsx` |
| `42ce3944c3` | 2026-10-08 | `datetime_format`; message ID once per message; hint and footer on one line | `DateTimeFormat`, `toolFooterShowsMessageID` in `config/index.tsx`; `Locale.time`/`date`/`todayTimeOrDateFirst` format argument and `pattern` in `util/locale.ts`; `toolFooter`, `expandHint`, `BlockTool.hint` in `routes/session/index.tsx`; `test/util/locale.test.ts`, `test/config.test.tsx` |
| `ea714f8a10` | 2026-10-08 | Running tool call start time and stopwatch; tenths up to 11m on finished calls; Task spinner footer; blank line before a prompt's footer | `createTicker`/`secondTicker` in `util/ticker.ts`; `Locale.stopwatch`, `Locale.duration(_, tenths)`; `toolFooter`, `formatToolTimestamp`, `InlineToolRow` spinner branch, `userFooterGap` in `routes/session/index.tsx`; `test/util/ticker.test.ts`, `test/util/locale.test.ts`, `test/cli/tui/inline-tool-wrap-snapshot.test.tsx` |
| `c6420431f8` | 2026-10-11 | Today decisions read a shared local-day signal and flip at midnight | `createDayClock`/`localDay` in `packages/tui/src/util/day.ts`; `isToday` in `util/locale.ts`; `test/util/day.test.tsx` |
| `29d378f2ca` | 2026-12-19 | `footer.machine`: the Vibeterm machine that wrote a message, dim, as `@mini` after the variant. Default `assistant`; it can also be chosen for prompts. A message without Vibeterm's stamp shows nothing, and an unnamed machine shows the start of its ID. The stamp is not sent to the model | `messageMachine` in `packages/tui/src/util/message-machine.ts`; `machine` in `Footer` and `footerSelections` in `packages/tui/src/config/index.tsx`; `test/routes/session/machine-footer.test.tsx`; "the machine stamp the TUI footer shows never reaches the model" in `packages/opencode/test/session/message-v2.test.ts` |
| `aa38d3f5bd` | 2026-12-28 | `footer.duration` on prompts: how long one waited until a step read it, from 10 seconds up. `footer.time` for prompts also covers a prompt on its way and the note of a used next-turn override | `details` and `PROMPT_WAIT_MS` of `UserMessage`, and `SubmittingPrompt`, in `routes/session/index.tsx`; `time` of `NextTurnNotice` |
| this commit | 2026-12-31 | `agent`, `model`, `variant` on every prompt row, `message_id` and `machine` where they were missing. Unset, `agent` and `model` select what they showed before, so an unconfigured transcript keeps its look; `footer_variant` means assistant footers. See [Rows](#rows) | `profileDetails`, `promptDetails`, `overruledDetail`, `FooterDetails`, `wrapFooter` in `routes/session/message-footer.tsx`; `UserMessage`, `SubmittingPrompt`, `RefusedPrompt`, `linkedFooter`, `usedNextTurn` in `routes/session/index.tsx`; `footerSelections` in `config/index.tsx`; `Refusal.profile` in `prompt/admission.tsx`; `test/routes/session/message-footers.test.tsx` |

### Rows

- Queued, paused, inbox, started and read mid-turn prompts, whoever sent them: what they were sent with, and once a step read them, what that ran on. One a person sent that ran on something else shows both.
- Submitting, unconfirmed and accepted prompts: what is being sent. No machine, since the server has not stored one.
- A prompt that was not sent: what was sent with it, when it was submitted, and its ID, by the `error` type.
- Resubmitted messages, the continuation after a compaction and a used next-turn override: as above; while the profile keys are unset they keep the profile they always named. An override note compares selected parts of the override to the step that read the receipt's input, using the model the provider recorded if available; without that step it shows the applied override alone.
- A compaction: model, variant, machine and ID below the divider, by the `compaction` type. The ID is left out only while the message's body footer is shown with that ID.
- Notices: no profile, since no model reads them.
- Older chat: what a prompt was sent with. Which step read it is not known there.
- A prompt that waits keeps its footer space after the badge clears, even if the badge was all it showed. A longer actual profile or a time that gains a date at midnight can still take more space. A time that word wrap would split starts a new row in prompt footers, sent or on their way; that is a real line break, so a selection across it copies one. Other rows still wrap as the terminal library does.

## Verification

- `bun typecheck` in `packages/tui` - exit 0 after each commit.
- `bun test --timeout 60000` in `packages/tui` on `1ca196f2b2` - 349 pass,
  1 skip, 0 fail; focused config/navigation/inline-tool tests after
  `4c6be131b4` - 51 pass, 0 fail. Upstream stack `cc947a75a7` - 45 pass.
- Pre-push hook (`bun turbo typecheck`) 30/30 on every push.
- `42ce3944c3`: full `packages/tui` suite 368 pass, 1 skip, 0 fail. Isolated
  captures: `datetime_format` `YYYY-MM-DD`/`HH:mm:ss` gives
  `▣  Build · QA Model · 15:43:04 · 1.2s · 4.6s total · msg_...`; with every
  key `"all"` a vtps block ends `Click to expand · 15:43:03 · 1.5s` (no
  repeated ID); `message_id: "tool"` gives `Click to expand · 3:46 PM · 1.5s
  · msg_...`; footer off leaves `Click to expand` alone. Raw SGR mouse
  events through tmux: a click on the hint expanded the block
  (`Click to collapse · ...`), a click on its `msg_` copied it (toast
  `Copied msg_...`) and left the block expanded. `{}` still matches vanilla.
- `ea714f8a10`: full `packages/tui` suite 377 pass, 1 skip, 0 fail. Isolated
  capture with a 68 s plugin tool `slow`: `⚙ slow [what=wait] · 17:25:45 · 0s`,
  `· 14s` at +20 s, `· 1m 0s` at +66 s, then `· 17:26:53 · 1m 8.0s` once
  finished. A prompt shows a blank row before `17:25:41 · msg_...`; a pasted
  prompt ending in two newlines gets no extra row.
- `c6420431f8`: full `packages/tui` suite 455 pass, 1 skip, 0 fail on the
  `v1.19.0` base. Fake-timer tests: a rendered tool footer goes from
  `22:01:28 · 464ms` to `2026-10-11 22:01:28 · 464ms` when the clock crosses
  midnight with no other trigger; 30 readers add exactly one pending timer,
  still one after two firings. Isolated TUI with a `--preload` that shifts
  `Date` to 23:58:30: footers read `22:16:33`; about 90 s later, with no
  input, `2026-10-11 22:16:33 · 403ms` and the turn footers likewise.
- Manual surface: isolated `XDG_*`, `OPENCODE_DB`, tool/plugin data dirs,
  tmux socket `oc-footer-qa`, fake OpenAI-compatible provider with a
  `high` variant and a `tool/vtps.ts` plugin tool taking a multi-line prompt:
  - `{}` matches vanilla: `▣  Build · QA Model · 2.9s`.
  - legacy keys (`footer_variant`, `turn_timing`, `timestamps: "user,tool"`,
    `model_label: "id"`) match the pre-change build `bd9676d499` line for
    line: `▣  Build · qa/qa-model · high · 1.0s · 1.8s total`.
  - mixed (`model: false`, `time: "important"`, `duration:
    "assistant,tool"`, `message_id: ["user"]`): `▣  Build · high · 10:59 PM
    · 783ms`, user line `10:59 PM · msg_...`.
  - `all`: `▣  Build · QA Model · high · 12:18 AM · 1.6s · 3.6s total ·
    msg_...`, and vtps inline `⚙ vtps [...three lines...]` then
    `12:18 AM · 1.5s · msg_...` aligned under the text.
  - `/turn-durations` with `footer` unset persisted `turn_timing_duration:
    true` in kv; with `footer.duration` set it left kv untouched.

## Timeline

- 2026-10-07
  [`ses_ee68aab01ffei41gwUGJ5ESj6W`](../sessions/2026-10-07-tui-footer-elements.md)
  - `1ca196f2b2`, `efc7b3db27`, `4c6be131b4`: build, docs, PR #53877;
  installed on desktop and m4max; `footer` set to `"all"` for every key in
  both hosts' `tui.json`.

- 2026-10-08
  [`ses_ee68aab01ffei41gwUGJ5ESj6W`](../sessions/2026-10-08-tui-footer-datetime-format.md)
  - `42ce3944c3`: `datetime_format`, message ID once, hint line; PR #53877
  branch `2b2a43d6db` and body updated; installed on desktop and m4max;
  `datetime_format` set in both hosts' `tui.json`.
  - `ea714f8a10`: running tool call stopwatch, finished tenths up to 11m,
  blank line before a prompt's footer; PR #53877 branch `09ff703f7a` and
  body updated; installed on desktop and m4max.
- 2026-10-11 [`ses_ed5f9f826ffeno6fI51rL96d5Q`](../sessions/2026-10-11-upstream-v1-19.md) -
  rebased unchanged onto upstream `v1` `dfb56f76c7` (`v1.19.0`).
  Evidence: patch-identical in `git range-diff`; that session's gates.

- 2026-10-11
  [`ses_ee68aab01ffei41gwUGJ5ESj6W`](../sessions/2026-10-11-tui-footer-midnight.md)
  - `c6420431f8`: on-screen times switch to the date at midnight; PR #53877
  branch `3bd1b72349` (and `tui-tool-collapse` `0dde205f4a`) and body
  updated; installed on desktop and m4max.
- 2026-10-12 [`ses_ece4671adffe4Y4d8Yv35NSjXh`](../sessions/2026-10-12-v1-v2-patch-rig.md) -
  rig run: `tui-footer-elements` proved on `v1.19.0` (`footer-message-id`); v2 port cost L. See the [matrix](../README.md#tui-patches-on-v1-and-v2).
- 2026-10-12 [`ses_ecd4cb9a4ffexYnAMRzHjPZDUp`](../sessions/2026-10-12-tui-config-precedence.md) -
  [tui.json over remembered toggles](./2026-10-12-tui-config-toggle-precedence.md): `footerConfigured` answers per element and entry type, so legacy `turn_timing` claims turn toggles; footer toggles toast and outlive a session switch.
  Evidence: `e64c11cd60`; branch `tui-footer-elements` `18bd0ca06f`.
- 2026-12-19 [`ses_d6f3cb000ffeNoixBIG0Hi9LeH`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6f3cb000ffeNoixBIG0Hi9LeH) - `29d378f2ca`: `footer.machine`, from the stamp described in [machine provenance](./2026-10-10-machine-provenance.md).
- 2026-12-28 [`ses_d447e4b30ffeFTfT1bGTN6ZwN7`](../sessions/2026-12-28-chat-entry-times.md) - `aa38d3f5bd`: how long a prompt waited, and two entries without a time.
- 2026-12-31 [`ses_d331afceaffeLFpzNKebbs0Xlp`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d331afceaffeLFpzNKebbs0Xlp), for coordinator [`ses_d63b75b4fffe55RYk6tGVpL6ds`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d63b75b4fffe55RYk6tGVpL6ds) - every message row takes the same footer details.
  Evidence: rendered tests per row and for keys that are off, a waiting prompt's height at 60 and 140 columns, and raw 60-column rows with every time whole, in `test/routes/session/message-footers.test.tsx`.

## Current maintenance notes

- Port to v2 once Vibeterm core runs on v2. Keep PR #53877's branch and body
  current when this feature changes (force-with-lease both remotes).
- Host setting: `"footer"` with all seven keys `"all"` in
  `~/.config/opencode/tui.json` on desktop and m4max; the legacy
  `footer_variant`, `timestamps` and `turn_timing` keys are still present
  there and are overridden. `"datetime_format": {"date": "YYYY-MM-DD",
  "time": "HH:mm:ss"}` on both hosts.
- A closed PR does not follow pushes to its branch: GitHub still shows
  #53877's head as `cc947a75a7`; the branch itself is current.

### Upstream integration checklist

- Confirm `AssistantMessage` still draws its footer from `details()` and every
  tool renderer still passes `part` to `InlineTool`/`BlockTool`.
- Confirm `navigationTargets(..., "landmark")` still exists for `"important"`.
- Run `test/config.test.tsx`, `test/routes/session/navigation.test.ts`,
  `test/cli/tui/inline-tool-wrap-snapshot.test.tsx` and `bun typecheck` in
  `packages/tui`.
- With every key `"all"`, a plugin tool call footers `<time> · <duration> ·
  msg_...`; with `{}` the transcript matches upstream.
- Run `test/routes/session/message-footers.test.tsx`, and confirm a new row that stands for a message draws its footer through `message-footer.tsx`.
- Link a new timeline row to the current session record.

## Supersession or removal

- Not applicable; status is active.
