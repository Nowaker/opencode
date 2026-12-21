# Message footers name the machine that wrote each message

## Identity

- Workday: 2026-12-19 (review fixes 2026-12-21)
- Session: `ses_d6f3cb000ffeNoixBIG0Hi9LeH`
- Agent/platform: `Sisyphus - ultraworker` on `anthropic/claude-opus-5-5` / darwin (mini)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `feat/footer-machine`, `fix/footer-machine-review`, `fix/footer-machine-row-width`
- Upstream base: `006d837c50` (`github-v1.2.25` line)
- Source result commit(s): `29d378f2ca` (landed), `d5c279dd4a` (review fixes, on `fix/footer-machine-review`), `c14135ce4b` + `f7898dda38` (the same review fixes on current dev-nowaker plus the row-width budget, on `fix/footer-machine-row-width`)
- Forklog commit: this file's introducing commit

## User requests

Damian, relayed verbatim by the fork coordinator `ses_ef8235798ffejGr4sa22eXmVNv`:

> we need dump-messages.ts and alike, and also opencode tui footers, and portal, to show the vibeterm machine that emitted given event. it will not show up in the content submitted to the AI - it's for us.

## Goals

- The TUI footer names the Vibeterm machine that wrote each message, dim, from `vibeterm.creator`.

## Constraints and non-goals

- Display only: nothing reaches the model.
- No new stamp; the existing `MachineProvenance.Message` is read.
- The opencode-tools half (dump tools, vibeterm-api, `_lib/message-machine`) and Portal are recorded in their own repositories.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| opencode | `dev-nowaker` | `671b0c5de8` | `29d378f2ca` | worker landed `feat/footer-machine` (rebased `c2eedb9de0`) on origin and nowaker-github before the coordinator's no-land rule reached it; kept after review |
| opencode | `fix/footer-machine-review` | `14da61dbad` | `d5c279dd4a`, `a2a7e8c138` | review fixes, pushed as a branch only; kept as reviewed |
| opencode | `fix/footer-machine-row-width` | `96860eaf7e` | `c14135ce4b`, `f7898dda38` + this forklog commit | review fixes on current dev-nowaker and the footer-row budget, pushed as a branch only |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Message footers name the machine that wrote each message](../features/2026-12-19-footer-machine.md) | new, then fixed forward | TUI render tests, parity table, model-input byte equality, real PTY capture |

## Other delivered work

- opencode-tools: `_lib/message-machine` (`messageMachineLabel`), machine in dump and live-messages headings, vibeterm-api serving `vibeterm.creator` (`33032a3ec`, `6fd40faec`; review fixes on `fix/message-machine-review`).

## Verification

- See the feature record; every command listed there ran in this session.

## Build and install

- Build command: not run. The coordinator builds and installs after its review.
- Installed artifact: not installed by this session.
- Running services: not applicable.

## Commit provenance

- `29d378f2ca` - footer element, tests, docs.
- `d5c279dd4a` / `c14135ce4b` - review fixes.
- `f7898dda38` - the narrow-row room measured from the footer row, so the scrollbar counts.
- Required trailer: `AI-Session-ID: ses_d6f3cb000ffeNoixBIG0Hi9LeH`

## Unknowns and blocked verification

- The prompt footer (`footer.machine: "user"`, off by default) has no width policy; its time comes first, so a wrap moves only the label and the message ID.
