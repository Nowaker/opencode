# TUI UI batch: SUBMITTING check, go to bottom, ledger collapse, paste keys

## Identity

- Workday: 2026-12-14
- Session: [`ses_d883f096effe4iXcrVTCtGFo2k`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d883f096effe4iXcrVTCtGFo2k) (on hania-arch), worker for coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv)
- Agent/platform: Sisyphus, anthropic/claude-opus-5-5 high / linux (hania-arch)
- Repository: `webapps/opencode`; opencode-tools for the settings side
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/tui-ui-batch`; opencode-tools `tui-ledger-setting`
- Upstream base: `dev-nowaker` `0976097edf`, upstream `v1` merge-base `006d837c50` (v1.19.5)
- Source result commit(s): `654995e2d3`, `2aafa488a5`, `985a759a0f`; opencode-tools `04a230947`
- Forklog commit: this file's introducing commit

## User requests

> about Sending prompt... thingie in the bottom. it's great it's showing there, but what i don't like is the fact that my prompt disappears and i have to believe that this will either get submitted successfully and show in the log, or get back to my prompt if it fails. i know it works well, but i'd rather see that prompt in the queue in the chat log, on the very bottom, with inboxes, in progress stuff and others above it, and mark it with SUBMITTING badge or something. this way i see what is getting submitted. and can read it, think of my next prompt, etc.

> tui: when i'm scrolled up, there is no indication there is new content below. i think we need some indicator like [>> pointing down] go to bottom [>> pointing down] button, maybe showing in the very bottom left of the chat log, floating over content; or in that empty divider line between prompt field and chat log.

> tui: `<!--vibeterm-ledger-end-->` thingie - it should be click to expand/collapse. it's massive, not needed to be seen by default. settable by vibeterm settings, default: true (collapse).

> and visualize those single letter shortcuts somehow. the ticks probably need a line of explanation somewhere.

(The paste layout Damian proposed is quoted in [the paste keys feature](../features/2026-12-14-paste-dialog-keys.md).)

## Goals

- Items 2-4 built with `tui.json` knobs (default on), docs and schema descriptions; item 1 checked against what already ships.

## Constraints and non-goals

- No build, install or push: `dev-nowaker` was on hold; the coordinator lands both repositories after the gate.
- No knob for the SUBMITTING preview: turning it off would only bring back the disappearing prompt (coordinator agreed).

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` | `feat/tui-ui-batch` | `0976097edf` | this forklog commit | three feature commits and this record |
| `opencode-tools` | `tui-ledger-setting` | `9409cf2f6` | `04a230947` | one commit |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Unconfirmed prompts in the transcript](../features/2026-12-02-tui-prompt-acceptance-provenance.md) | re-verified, unchanged | real TUI run below |
| [A go to bottom line while scrolled up](../features/2026-12-14-tui-jump-to-bottom.md) | new | `654995e2d3` |
| [Collapse the Vibeterm ledger](../features/2026-12-14-tui-ledger-collapse.md) | new | `2aafa488a5`, opencode-tools `04a230947` |
| [Paste dialog keys](../features/2026-12-14-paste-dialog-keys.md) | new | `985a759a0f` |

## Verification

- Item 1 (SUBMITTING), source TUI from `dev-nowaker` in scratch XDG, fake provider, a test plugin holding `chat.message` 8 s or throwing: a slow submit showed the full text at the bottom of the transcript with a SUBMITTING badge and then became the user message; a failed submit removed the preview and restored the composer ("Not sent (...) - restored to the prompt"); a submit during streaming sat below the streaming turn and a QUEUED entry; the first prompt of a new session showed the preview as soon as its route opened. It ships in `5ebb5cc142` (vt-832 on both hosts); the report came from a tab started before that install.
- Items 2-4: see each feature's Verification. `bun typecheck` in packages/tui exit 0 after each item.

## Build and install

- Build command: not run. Installed artifact: not installed. Running services: not touched.

## Commit provenance

- `654995e2d3`, `2aafa488a5`, `985a759a0f`, opencode-tools `04a230947`.
- Required trailer: `AI-Session-ID: ses_d883f096effe4iXcrVTCtGFo2k`

## Unknowns and blocked verification

- ctrl+v itself was not pressed in the rig: it reads the system clipboard, which belongs to the live desktop. A bracketed terminal paste opens the same dialog.
