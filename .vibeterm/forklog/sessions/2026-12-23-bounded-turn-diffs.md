# Stored turn diffs stop holding whole files

## Identity

- Workday: 2026-12-23
- Session: [`ses_d63614081ffe82fwaUbRl4Y8KI`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63614081ffe82fwaUbRl4Y8KI)
- Agent/platform: `Sisyphus` on `anthropic/claude-opus-5-6` / darwin (mini)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `bounded-stored-diffs`, `bounded-diffs-followups`, `review-panel-gap`
- Upstream base: `f5019b302d`
- Source result commit(s): `011457a5b2`, `d4191436be`, `884825175a`, `a26fce4187`
- Forklog commit: this file's introducing commit

## User requests

The disk coordinator `ses_e1bd6e6cbffe`, relayed by the fork coordinator:

> stored file diffs are what's growing opencode.db on mini. It went from 94.65 GB at 00:28Z to 98.98 GB at 09:01Z Dec 23

## Goals

- Store less from now on, without breaking a reader of the patches.

## Constraints and non-goals

- No stored row is removed or rewritten. The event table's copy is measured, not removed.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` | `bounded-stored-diffs` | `9a2637208f` | `011457a5b2` | one fix commit |
| `webapps/opencode` | `bounded-diffs-followups` | `5b04f34737` | `884825175a` | the review's follow-ups, two commits |
| `webapps/opencode` | `review-panel-gap` | `993075fbed` | `a26fce4187` | one fix commit |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A turn's stored diff holds the lines around each change](../features/2026-12-23-bounded-turn-diffs.md) | new | tests and sizes in the feature |

## Other delivered work

- Readers checked: the web app and `session-ui` (changed), the TUI diff viewer (shows partial patches, and "No patch available for this file." for an empty one), export, session fork and compaction (pass patches through). Portal and opencode-tools don't read the patch text.

## Verification

- See the feature.

## Build and install

- Not built or installed by this session.

## Commit provenance

- `011457a5b2` - store the lines around a change, not whole files
- `d4191436be` - keep a turn's diff from blocking the process or the database
- `884825175a` - say when a diff was left out, and only then
- `a26fce4187` - the review panel says how many lines a diff leaves out
- Required trailer: `AI-Session-ID: ses_d63614081ffe82fwaUbRl4Y8KI`

## Unknowns and blocked verification

- The browser check used diffs from a fixture, not a real session.
