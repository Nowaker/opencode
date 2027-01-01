# Stored session events count the excluded todo texts instead of repeating them

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `omit-event-keys`
- First local commit: `da7535de53` (`b2c932fe8f` on the branch)
- Current local commit(s): `da7535de53`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: TBD

## Original request

From the fork coordinator [`ses_d63d4bd4cffe1wuhnRs1HsBQAu`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d63d4bd4cffe1wuhnRs1HsBQAu):

> The live event, the session row and everything a plugin or a client receives stay complete. Only the row in the `event` table changes. [...] Keep it to this one list. No general rule for large metadata. Old events stay as they are.

## Goals

- A `session.updated` row in the `event` table no longer holds `metadata.vibeterm.continuationAuthority.excludedTodoKeys`. It holds `{"omitted":"todo texts, kept on the session row","count":2502}`.
- No exclusion is lost: a dropped key could start finished work again.

## Non-goals

- The session row keeps the whole list and is still rewritten on every update.
- The patches in `message.updated` are stored as before. `storedData` is where they could be left out later.
- Stored events are not rewritten.

## Rationale and constraints

- Every grant of work adds the text of all current todos and nothing is removed, so a coordinator that rewords its todos collects thousands. Old keys can't go: Vibeterm promises that removing a todo doesn't make its text eligible again.
- Vibeterm's packed form was not an option: packed lists may not leave their machine, so one would stop session sync.
- The marker is deliberately not a list Vibeterm can read. An empty list would read as "nothing is excluded".
- On a replay the row's `vibeterm` data wins over the event's (`MachineProvenance.mergeMetadata`, since `20670c19cd`), so the projector needed no change.
- A repeated event is compared in its stored form, so one stored whole before this change still matches.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `da7535de53` | 2026-12-23 | marker instead of the list in stored `session.updated` events | `storedData` in `packages/core/src/event/stored.ts`, called in `commitDurableEvent` in `packages/core/src/event.ts` |

## Verification

- Real session rows of five coordinators copied into scratch databases, each updated 4 times through a server: 20 events took 5,839,488 bytes on the installed `1.19.6-vt-1114` and 586,500 with this change. The largest went from 471,291 to 67,567 bytes. No row's list changed.
- Older OpenCode (`1.19.6-vt-1114`): `/sync/replay` of a new event over an existing row answered 200 and kept all 2,502 keys. Three times it opened a database written by the new code; listing, reading, updating and `/sync/history` worked and no list changed. In one earlier try its first request got no answer; that did not happen again in the three later tries, which had a request time limit.
- Vibeterm (`beginContinuationWork` in opencode-tools) refuses to grant work on a row that holds the marker.
- Readers of stored `session.updated` events, checked by reading the code: opencode-tools uses counts, sequence numbers, `lastExecution` and `pause`, or copies rows as they are; Portal reads only live events; the v2 session stream filters these events out; the v2 importer deletes v1 events unread. Workspace sync replays them, and none of the five machines has a workspace.
- `session-projector.test.ts`: three of the five new cases failed before the change. The two replay cases passed before it too.

## Timeline

- 2026-12-23 [`ses_d63614081ffe82fwaUbRl4Y8KI`](../sessions/2026-12-23-counted-todo-exclusions.md) - introduced.

## Current maintenance notes

- Fix this before anyone here uses experimental remote workspaces (`OPENCODE_EXPERIMENTAL_WORKSPACES`). The full list is guaranteed in live events, but not in ones that workspace sync replays. Found in review, not tried; no machine has a workspace.
  - `syncHistory` publishes the stored rows it replays, so subscribers get the marker even when the session row kept its list. A client that sent that `vibeterm` object back through `setMetadata` would overwrite the list. The fix is to publish the row's metadata on a replay.
  - Warping a session to a new remote can leave the marker on the remote's row, if the session was created without the authority record. Later events can't repair it, so work there stays refused. The fix is to send the row's list along with the warp.
  - Warping back from a remote on an older build that stored the event whole can fail with "Replay diverged". Upgrade both sides first.
- On an upstream bump, check that `commitDurableEvent` still stores and compares `storedData(...)`, and that `mergeMetadata` still lets the row win.
