# Chat visibility: compact entries, quick controls and saved choices

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `chat-visibility`, rebased for landing as `visibility-integration`
- First local commit: `698ee821bb`
- Current local commit(s): `698ee821bb` through `46bbca8503`, `bfd3b95473`, `13cc48612b` and `cd7aefb179`, all 19 listed under Changes
- Upstream base when introduced: `f5019b302d` (upstream `v1`)
- Last checked against upstream: `f5019b302d`
- Upstream: none. v1 TUI only. It extends the [transcript filter](./2026-10-16-transcript-filter.md), which has no PR either.

## Original request

Damian, 2026-12-20 01:06 local time, to coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv):

> new feature: visiblity toggles. one modal screen where all about chat log is configured. what shows, what doesn't.
> including:
>
> - whether thinking shows and streams, or only thinking header shows and is expandable, or it doesn't show at all (except when actively thinking, but when thinking stops and jump to the next thing eg tool call, it no longer shows thinking block)
> - whether tool calls show at all, and their outputs, and how much, whether some and expand for more etc (all per our settings that already exist)
>   - note on not showing at all: if something that is configured to not show at all, it shows as one line, expandable to see, behind a description of what is happening (tool call -> which one, thinking, whatever)
> - visibility of blocks like final ai answer, the mid-answer (e.g. after a fresh prompt, i see a thinking block, and then a brief ai response, and then a stream of thoughts and tool calls, barely any messages, but sometimes yes, i don't know if they are of different type, but each type should have a switch) - including user prompts that are vibeterm generated/submitted, e.g. vtss/vtns, but also question answers (these should be considered user prompts, but a special category - answers); everything need to be view-togglable.
> - what shows and how, gets saved in vt settings. in-oc-tui visibility settings can be changed for this session-loading (^D reopen gets back to default), but also have a button to preserve them for this session, project, project category / whatever we call nowaker/ for nowaker/opencode-tools, and global. these settings must be backed by vibeterm, and work well with cascading (but also the opposite way, i set it say on m4max, per session, and it should be sent to vt master, and preserved, and cascaded) [...]
> - apart from modal with all visibility settings, have some shortcuts for each for easy toggling, maybe through a leader key and then a single key; different leader than the regular opencode one imo)
> - also buttons for easy toggling somewhere; not everything but lets say most important ones like show/hide vt-non-human prompts, show-hide tool calls (except for privileged ones like todos, questions, or something, see ^i surface to see what was identified as something "more"; or maybe it not be on/off toggle but multi click toggle  - first hides non-privileged ones, then all, then shows all again; be creative); i think the empty line just above the prompt where nothing never gets written because chat is one line above it, is the place for those toggles, on the right.

## Goals

- `/filter`, `ctrl+x f` (`session_transcript_filter`) or **Controls** above the composer opens **Chat visibility**. An unticked kind leaves a one-line label such as `▸ Tool call: bash`, and a click opens that one entry without changing the choice.
- New rows: VT-forwarded prompts, Machine messages, Question answers and Tool outputs. A call and its result compact separately.
- Thinking has three modes: **Stream** is open, **Header** starts with the expandable header, **Compact** starts with a label. `/thinking` cycles them.
- **Tools baseline** cycles **All**, **Important** and **Compact**. Important keeps questions and todo updates: `question`, `todowrite`, `vibeterm_async_question` and `vibeterm_ask_input`. Going back to All leaves the choices per tool and file action as they were.
- The row above the composer has **Controls**, **Machine** shown or hidden, and **Tools** with its mode. A narrow terminal drops them from the right. The row is not drawn in a subagent's session or while a permission or question waits.
- A change lasts until the TUI exits, per session. **Save to Session**, **Project**, **Category** or **Global** keeps it in Vibeterm's settings.

## Non-goals

- Changing stored messages, what the model receives, or which tools run. This is a view, not redaction.
- Filtering `/export`, which keeps its own options.
- opencode v2.

## Rationale and constraints

- Running and pending calls, active thinking, text that is still streaming and live subagents always show. A failed call shows while Errors is ticked. Text counts as a final answer or a progress note only once the message is complete or something follows it.
- Who wrote a prompt comes only from the delivery record bound to the message. Pasted text that looks like a Vibeterm header stays an ordinary prompt.
- A permission or question closes the dialog and gets the keyboard, and the dialog cannot be opened while one waits.
- Compacting or opening an entry keeps the reader's place: `keepScrollAnchor` follows the message or part ID, and each tool result has an ID of its own.
- `visibility_leader` is a separate prefix with no key by default: then `f` opens the dialog, `v` toggles Machine messages, `t` cycles Tools and `r` cycles Thinking. It takes one key. A key OpenCode or the normal leader already needs (`ctrl+g`, `ctrl+v`, `ctrl+i`, tab, `ctrl+o`, `ctrl+d`) is ignored.
- Starting values come from the most specific saved setting, then from tui.json `transcript.show` and the older choices in `kv.json`, which are only read.

Saving:

- The TUI runs `vibeterm-chat-visibility` from opencode-tools, at the absolute path in `VIBETERM_CHAT_VISIBILITY_COMMAND` or else from `PATH`, without a shell and with a fixed list of environment variables. A read has 2 seconds. A save can go to the settings master over ssh, so it has the limit the read names (`saveLimitMs`, 25 seconds) plus 2, or 15 with a Tools version that names none. After 5 seconds the dialog adds **Still saving…**. Without it, or with another version, saving is unavailable and everything else works.
- **Saved to ...** appears only after a reply with the same request ID. A save whose outcome is unknown offers **Retry**, which sends the same request again, so it cannot apply twice.
- Only changed fields are sent, each with the revision it was read at. If one changed in the meantime, nothing is applied and the edits stay for another try.

- On machines that share their Vibeterm settings, a project, category or global choice is saved on the settings master and reaches every machine; a session's is saved where the session lives, and another machine's refusal names that machine.
- When the settings master can't be reached, nothing is saved or kept for later: the status names that machine, the picked choices stay and the save rows can be used again at once. An earlier version kept such a save and sent it later. It was dropped before landing, because the races between a waiting save, a newer one and a failover weren't worth it for a display choice.
- Opening the dialog reads the saved settings again, without clearing the save rows meanwhile.

Behavior that changed for everyone:

- The dialog, `/thinking` and **Show generic tool output** no longer write to `kv.json`. Choices remembered there before still apply on every start.
- The export dialog starts from tui.json and `kv.json`, not from what Chat visibility shows.
- **Show/Hide tool calls** in the palette became **Cycle tool visibility**.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `698ee821bb` | 2026-12-19 | The optional key prefix | `visibility_leader`, `session_toggle_machine_messages` in `packages/tui/src/config/keybind-definitions.ts`; `registerVisibilityLeader` in `keymap.tsx` |
| `4a505d30b5` | 2026-12-19 | Read and save through Vibeterm, by scope | `chat-visibility-settings.ts`, `createChatVisibilitySaveController` in `chat-visibility-save.tsx` (`packages/tui/src/routes/session/`) |
| `0999a06a98` | 2026-12-19 | The one-line label that opens, and the row of quick controls | `TranscriptDisclosure` in `transcript-disclosure.tsx`; `ChatVisibilityStrip` in `chat-visibility-strip.tsx` |
| `72ad412f44` | 2026-12-19 | The new kinds, and choices kept per session until exit | `promptKind`, `proseKind`, `importantTool` in `transcript-classifier.ts`; `createTranscriptVisibility` in `transcript-visibility.ts`; `Kinds` in `transcript-filter.ts` |
| `da8a47babb` | 2026-12-19 | Docs; the entry for `/details`, which had no command, is gone | `tui.mdx` "Transcript filter" |
| `d81d9912b9` | 2026-12-19 | A save's reply reaches the session it was made in | `createSessionChatVisibility` in `session-chat-visibility.ts` |
| `115f768f23` | 2026-12-19 | Wired into the transcript and the dialog; `context/thinking.ts` loses its stored mode | `openChatVisibility`, `cycleTools`, `cycleThinking`, `exportDefaults` in `routes/session/index.tsx`; `DialogTranscriptFilter`; `TranscriptShow` in `config/index.tsx` |
| `7a2c3d0c6e` | 2026-12-19 | The selected save row stays on screen when the list changes | `selected` in `dialog-transcript-filter.tsx` |
| `7aea207b29` | 2026-12-19 | The same, after the new rows are laid out | `pendingReveal` in `dialog-transcript-filter.tsx` |
| `87995797de` | 2026-12-19 | The draft of this record | `specs/chat-visibility-forklog-draft.md` |
| `fcc0b0b5a8` | 2026-12-19 | An unknown outcome is retried with the original request, even if the scope is gone; fixed environment for the command | `send` in `chat-visibility-save.tsx`; `invoke` in `chat-visibility-settings.ts` |
| `4be20506c1` | 2026-12-19 | Only bound delivery records name a writer; text settles when its message is complete | `promptKind`, `proseKind` |
| `736e22827c` | 2026-12-19 | The reader's place survives compacting and opening | `keepScrollAnchor` in `packages/tui/src/util/scroll.ts` |
| `c046f1f9b4` | 2026-12-19 | Calls and results compact separately; a permission or question takes over from the dialog | `ToolCallDisclosure`, `ToolOutputDisclosure` in `routes/session/index.tsx`; `clear({ restoreFocus })` in `ui/dialog.tsx` |
| `2f969b787d` | 2026-12-19 | Docs: what can be compacted | `tui.mdx` |
| `46bbca8503` | 2026-12-19 | The same separation for Read, Glob, Grep and WebSearch results, with stable IDs | `toolOutputRowID` in `transcript-disclosure.tsx` |
| `bfd3b95473` | 2026-12-29 | Saving on machines that share settings: 15 s, refusals that name a machine, a fresh read on opening | `reread`, `reasonText` in `chat-visibility-save.tsx`; `saveTimeoutMs` in `chat-visibility-settings.ts` |
| `13cc48612b` | 2026-12-29 | A save waits for Vibeterm's own limit plus 2 s, **Still saving…** after 5 s, refusals for a retired or replaced machine | `send`, `reasonText` in `chat-visibility-save.tsx`; `saveLimitDefaultMs`, `saveGraceMs` in `chat-visibility-settings.ts` |
| `cd7aefb179` | 2026-12-29 | A retry keeps the limit of its first save | `limitMs` of `Attempt` in `chat-visibility-save.tsx` |

## Verification

Reported by [`ses_d6db07eecffe9VLlO6YshCb4kd`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6db07eecffe9VLlO6YshCb4kd) on mini:

- At the landed `46bbca8503`, run `hrd_mxvnli7bdbffe00ff3`: typecheck of `packages/tui` clean; 206 pass, 0 fail in 19 files covering Chat visibility, keymap, config, composer and startup draft.
- Manual surface at the landed commit: installed by the collector as `1.19.6-vt-982-f5019b302d`. In an isolated terminal of 80x48 with scratch settings, `/filter` opened the dialog, one save of Thinking to Session was confirmed, and a new process started with it. The transcript was unchanged.
- Manual surface before landing, on earlier versions of the branch at 80 and 120 columns: the quick controls by mouse; `ctrl+x f`, F8 then f with `visibility_leader` set to F8, and `/filter`; forwarded, scheduled and answered prompts (120 columns only); Vibeterm's command missing, too old, saving and refusing; and a lost confirmation retried (80 columns only).
- Not tried on screen: thinking and text changing from live to finished. The fixtures were finished sessions.

Reviewed for the coordinator: two earlier versions were rejected, the second at `3e9356c13d`, and `7b1629b176` was accepted. Both are on the pushed branch `chat-visibility`. The 16 landed commits are the same patches rebased onto `ade311f3d9`.

The tests are in `packages/tui/test/routes/session/`: `transcript-visibility`, `transcript-filter`, `transcript-filter-dialog`, `tool-output-visibility`, `transcript-disclosure` and the five `chat-visibility-*` files. `packages/tui/test/visibility-keymap.test.tsx` covers the prefix.

Saving on machines that share settings (`bfd3b95473`), by [`ses_d6daea124ffeRPqZGT3YjYa2e0`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d6daea124ffeRPqZGT3YjYa2e0) on desktop:

- `tsgo --noEmit` of `packages/tui` clean; 40 pass, 0 fail in `chat-visibility-settings`, `chat-visibility-save`, `chat-visibility-modal` and `chat-visibility-strip`.
- Manual surface: the TUI from source at 100x46 with scratch settings and the real `vibeterm-chat-visibility`, on 2026-12-28 with the earlier version: Save to Session wrote the session's metadata. The refusal for an unreachable master was checked with the real command of opencode-tools `114d30ea91` and a real ssh that failed, and in the rendered controls of `chat-visibility-save`, not in a running TUI.
- `13cc48612b`: 43 pass, 0 fail in the same four files, `tsgo --noEmit` clean. The new status line was checked in the rendered controls, not in a running TUI.
- `cd7aefb179`: 44 pass, 0 fail in the same four files, `tsgo --noEmit` clean.
- Not tried: a save over a real ssh connection to another machine.

## Timeline

- 2026-12-19 [`ses_d6db07eecffe9VLlO6YshCb4kd`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6db07eecffe9VLlO6YshCb4kd) - introduced, landed by the coordinator as `46bbca8503`, installed on mini. The work ran from 01:13 to 03:56 on 2026-12-20.
- 2026-12-28 [`ses_d6daea124ffeRPqZGT3YjYa2e0`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d6daea124ffeRPqZGT3YjYa2e0) - saving on machines that share settings, with opencode-tools `feat/chat-visibility-fleet-save`. [Session record](../sessions/2026-12-28-chat-visibility-fleet.md).

## Current maintenance notes

- The other half of saving is opencode-tools `_lib/chat-visibility` (`ffebb2574`, `39b63a917`, `489b0b2f9`). Its README is the contract; change the fields and scopes on both sides together.
- A new kind of entry needs a row in `Kinds`, a branch in `count` and `anyShown`, a `TranscriptDisclosure` in the renderer, and its field in `booleanFields` here and in opencode-tools `_lib/chat-visibility/wire.ts`.
- [Find](./2026-12-19-chat-find.md) takes the place of the quick controls while it is open, and opens a compact entry through `findReveal`.
- `tui.mdx` and the `tool_output` setting's description said until 2026-12-23 that **Show generic tool output** is remembered across restarts. Since `115f768f23` it is not.
