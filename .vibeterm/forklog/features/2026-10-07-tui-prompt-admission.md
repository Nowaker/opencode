# Keep a failed prompt instead of losing it, without sending it twice

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `submit-retain-draft`, `prompt-admission`
- First local commit: `777a8045b8`
- Current local commit(s): `777a8045b8`, `9612d23d3e`, `c55ad9c400`, `38a64a3d4a`,
  `c8356e7900`, `a27f434803`, `423914987f`, `78f558ead8`, `313bc88cfe`, `9936a766c7`
- Upstream base when introduced: `907b3bc518` (upstream `dev`, contains `v1.18.34`)
- Last checked against upstream: `dfb56f76c7` (upstream `v1`, contains `v1.19.0`)

## Original request

Assigned by coordinator `ses_ef8235798ffejGr4sa22eXmVNv` as item 22, quoting
the parent `ses_eebf2e45cfferJAfg1d5eBsDB6` on m4max:

> make failed prompt submissions recoverable and duplicate-safe. ... Scope:
> retain submitted text/attachments until admission acknowledgment;
> persistent pending feedback; restore/retain on definite rejection without
> overwriting edits typed meanwhile; reconcile ambiguous acceptance using
> stable identity before retry so no duplicates. Isolated TUI
> happy/failure/ambiguous/edit-during-pending QA and regressions required,
> matching docs updated. Existing native catch shows Failed to send prompt
> but composer clears immediately.

Incident: 2026-10-07T01:39:47Z, `err_436ddd0f`, `LockTimeoutError` /
`SQLITE_BUSY` in `Session.updateMessage` under `SessionHttpApi.prompt`; the
text vanished from the composer and was retyped.

## Goals

- A submitted prompt survives a failed admission: text, pasted parts and
  attachments come back.
- Text typed while the send was pending is never overwritten.
- An ambiguous outcome is reconciled by a stable message ID, so a resend
  cannot store the prompt twice.
- Persistent feedback while sending, after a rejection, and while unknown.

## Non-goals

- No whole-prompt blanket retry and no extra database-acquisition wrapper;
  `BEGIN IMMEDIATE` retry (60s budget) already lives in the server.
- The initial TUI work did not change the server API: `messageID` and part `id`
  were already accepted and
  upserted by ID. The server's handling of a known `messageID` did change
  (`9612d23d3e`): it never starts a second run for it.
- Shell (`!`) and slash-command submissions keep their existing paths.

## Rationale and constraints

- Upstream v1 clears the composer synchronously and only toasts on failure;
  the draft is unrecoverable.
- `POST /session/:id/message` returns only when the whole turn ends, so its
  response cannot be the admission acknowledgment. The text part's
  `message.part.updated` event (or a lookup by ID) is.
- Only the leading editor-context parts and the text part get client IDs:
  server-assigned IDs for the remaining parts are generated later and keep the
  parts in send order.
- Edit-during-pending policy (user's request, `c55ad9c400`, replacing the
  first version's stash): "i'd rather just prepend failed prompt, trim
  trailing whitespace, add\n\n--\n\n[current prompt], and leave the caret
  where the user was. (unless currentprompt.include(failedprompt) in ruby
  terms)". Part offsets are display cells, so the current prompt's parts
  move by the prefix's display width; the caret moves by its length in
  characters.
- One stored row does not prove one execution: `loop` skips the model only
  when the message's last reply finished cleanly, so a late admission of the
  same ID after a failed or aborted turn ran the model again. The guard sits
  in `SessionPrompt.prompt`, where every admission enters.
- A 502/503/504, a transport error, no response or a body that is not
  OpenCode's own is ambiguous. After OpenCode's own answer a lookup that
  misses means rejected; one that finds the message without the text part it
  was sent with is ambiguous too (`4a841a91c8`).

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `c8356e7900`, `a27f434803`, `423914987f`, `78f558ead8`, `313bc88cfe` | 2026-10-14 | Async HTTP acknowledgement waits for durable admission; confirmed rejection returns the original cause and `possiblyAccepted: false`; rejected concurrent duplicates stop rather than silently retrying | `SessionPrompt.prompt` admission Deferred; `promptAsync` handler; `PromptAdmissionError`; `test/server/prompt-admission.test.ts` |
| `38a64a3d4a` | 2026-10-08 | The send notice sits after `esc interrupt` (or `esc again to interrupt`, `aborting…`), two spaces apart, instead of replacing or hiding behind the running row | `admissionNotice`/`admissionShown` in the prompt component; `test/component/prompt-footer.test.tsx` |
| `9612d23d3e` | 2026-10-07 | A known message ID joins the admission in flight or returns the stored reply; never a second run | `SessionPrompt.prompt` (`admitting`, `reply`, `admit`) in `packages/opencode/src/session/prompt.ts`; "same message ID" tests in `test/session/prompt.test.ts` |
| `c55ad9c400` | 2026-10-07 | A rejected draft goes above text typed meanwhile (`--` separator, caret kept, unchanged if already contained) instead of the stash | `mergeFailedPrompt` in `packages/tui/src/prompt/merge.ts`; `giveBack` in the prompt component |
| `777a8045b8` | 2026-10-07 | Client IDs, admission tracking, reconcile by lookup, restore/stash, resend/restore commands, status-line states, sync dedupe of a re-stored message, docs | `packages/tui/src/prompt/admission.tsx` (`createPromptAdmission`, `PromptAdmissionProvider`); `Prompt` `submitInner` else-branch and `giveBack` in `packages/tui/src/component/prompt/index.tsx`; `message.updated` stale-ID removal in `packages/tui/src/context/sync.tsx`; `tui.mdx` "When a prompt fails to send" |

## Verification

- `bun test test/prompt/admission.test.ts` (packages/tui) - 10 pass: accept,
  event acknowledge, definite rejection release, stored-then-error, partial
  store, ambiguous resend reusing the ID, resend finds it stored, resend
  refuses while unreachable, late store picked up by polling, slow + missed
  event.
- `bun test test/cli/cmd/tui/sync-hidden-messages.test.tsx` - the new
  "same ID replaces the first copy" test fails with `src/context/sync.tsx`
  stashed (`Received + 1` extra row) and passes with it; 9 pass.
- `bun typecheck` and `bun run test` in `packages/tui` after rebasing onto
  `691eb77ded` - exit 0; 337 pass, 1 skip, 0 fail.
- Server idempotency: two `session.prompt` calls with the same `messageID`
  and text part `id` (`noReply`) - both 200, one stored message with one part.
- Manual surface (throwaway tmux socket `qa-submit`, scratch XDG/DB/tools/
  plugins dirs, `opencode serve` behind a fault-injecting proxy, fake
  OpenAI-compatible model):
  - Vanilla `github/dev` `a697115b20`: a 500 "database is locked" leaves an
    empty composer and only the toast; a 502 after the server stored the
    prompt shows a false "Failed to send prompt: bad gateway".
  - Patched A (happy): sent with a client `messageID`, one stored message.
  - B (500, not forwarded): "Not sent (database is locked) - restored to the
    prompt" in the status line and toast, text back in the composer; Enter
    sends it once.
  - C1 (stored, 502 back): no error shown, one stored message.
  - C2 (502, not forwarded): "Prompt may not have been received: bad
    gateway"; palette "Resend unconfirmed prompt" re-sent the same
    `messageID`; one stored message.
  - D (500 after 5s, new text typed meanwhile): "Sending prompt" spinner while
    pending; at `777a8045b8` the new text stayed and the original went to the
    stash. At `c55ad9c400` (draft and new text each holding a bracketed
    paste, caret between `abc` and `def`): the composer reads
    `<draft>\n\n--\n\n<new text>`, a typed `X` lands as `abcXdef`, and
    sending it stores both pasted bodies expanded in place. New text that
    already contains the draft is left alone ("already in the prompt"); an
    empty composer gets the draft back as it was.
  - Prompt history: one entry per prompt; the resent B was deduplicated.
- Double-run race (`tmp/qa/race.sh`, `race2.sh`: proxy holds or loses the
  original, the resend reuses the ID; fake model logs every call). Counts are
  user messages / assistant turns / model calls for the prompt:

  | Variant | vt-153 (`777a8045b8`) | `9612d23d3e` |
  |---|---|---|
  | RACE-LOCK: real SQLite write lock held 15s, response lost, resend while both pending | 1/1/1 | 1/1/1 |
  | RACE-HOLD: original held 12s, resend's turn completes first | 1/1/1 | 1/1/1 |
  | RACE-SLOW: original arrives during the resend's 15s turn | 1/1/1 | 1/1/1 |
  | RACE-FAIL: resend's turn fails at the model (400), then the original arrives | 1/2/2 | 1/1/1 |
  | RACE-ABORT: user aborts the resend's turn, then the original arrives | 1/2/2 (turn restarted) | 1/1/1 (stays idle) |

- `bun test --timeout 60000 test/session/prompt.test.ts -t "same message ID"`
  (packages/opencode): with `src/session/prompt.ts` at `ffbcbc958c` the failed
  and aborted cases fail (`Expected: 1, Received: 2` model calls); with
  `9612d23d3e` all 3 pass. `test/session` + `test/server`: 752 pass, 10 fail;
  the same 10 fail without the change (instruction, recorded native LLM,
  compression, schema error body, v2 location, experimental worktree,
  init-git, SDK routing, reference).
- `bun test test/prompt/merge.test.ts` (packages/tui) - 4 pass, including
  part offsets of both drafts with CJK text; TUI suite 341 pass, 1 skip.

## Timeline

- 2026-12-28 [The chat says why a prompt was not sent](../sessions/2026-12-28-refused-prompt-in-chat.md) - `719efa3b94`: a rejected entry leaves a refusal behind when its draft goes back ([feature](./2026-12-11-chat-message-prompt-refusal.md)).
- 2026-12-10 [Execution-home guard](../sessions/2026-12-10-execution-home-guard.md) - `ee4073c017`: restore definitively refused typed input, retain newer composer text, and expose the refusal and exact parts to a TUI plugin without authorizing a retry.
- 2026-11-18 [Atomic prompt admission and pause handoff](../sessions/2026-11-18-atomic-prompt-admission.md) - commit the user message, initial parts and any pause hold together. A rejected second part rolls back the whole prompt; the same ID can be retried.
- 2026-10-14 [`ses_ec6f8faa7ffeQU4hWGG3qv7cSp`](../sessions/2026-10-14-prompt-admission.md) -
  async endpoint admission contract and concurrent rejection proof, generated
  SDK, Oracle-reviewed candidate `313bc88cfe`, desktop install
  `1.19.0-vt-282-dfb56f76c7`. Evidence: linked session.
- 2026-10-07 [`ses_ee74c94dfffe71uYsYScadAio7`](../sessions/2026-10-07-tui-prompt-admission.md) -
  initial build on `dev-nowaker` above `691eb77ded`; desktop and m4max
  installs. Evidence: `777a8045b8`, linked session.
- 2026-10-07 [`ses_ee74c94dfffe71uYsYScadAio7`](../sessions/2026-10-07-tui-prompt-admission.md) -
  reopened: server never runs a known message ID twice; rejected draft merged
  above newer text instead of the stash. Evidence: `9612d23d3e`,
  `c55ad9c400`, linked session.
- 2026-10-08 [`ses_ee74c94dfffe71uYsYScadAio7`](../sessions/2026-10-07-tui-prompt-admission.md) -
  footer spacing (user: "should show two spaces after interrupt"): before,
  `⠴ Sending prompt` replaced `[spinner]  esc interrupt` and a rejection note
  was hidden while a turn ran; after, `[spinner]  esc interrupt  ⠴ Sending
  prompt`. Render test fails before (3/3) and passes after; tmux footer
  matrix (sending, checking, rejected, unknown beside running, again to
  interrupt, aborting, idle). Evidence: `38a64a3d4a`.
- 2026-10-11 [`ses_ed5f9f826ffeno6fI51rL96d5Q`](../sessions/2026-10-11-upstream-v1-19.md) -
  rebased onto upstream `v1` `dfb56f76c7` (`v1.19.0`). Conflict in
  `app.tsx`: `PromptAdmissionProvider` wraps v1's new
  `UpdateNotificationProvider` subtree. Evidence: TUI suite, that session.

- 2026-11-01 [`ses_e652b2871ffe8ePJ17VkrGTnma`](../sessions/2026-11-01-apply-revert.md) fixes disabled Enter being replayed after the textarea's IME deferral during [Apply revert](./2026-11-01-apply-revert.md). The immediate `onSubmit` guard retains the draft when Apply finishes; seven strict native scenarios and 68 related prompt regressions pass. This does not change admission or reconciliation semantics.

## Current maintenance notes

- `POST /session/:id/prompt_async` returns 204 after admission, not after the
  assistant turn. Confirmed absence on admission failure returns 400
  `{name: "PromptAdmissionError", data: {message, possiblyAccepted: false}}`.
  A failed message or part write rolls back admission, including any pause hold. An unreadable persistence outcome remains a server error.
- Async same-ID duplicates forward successful admission while joining the
  original turn. They terminate on shared rejection. Later explicit retries
  remain possible; synchronous callers keep their existing completion behavior.
- Upstream `v2` (`c28e9ec311`) already admits optimistically and restores the
  draft (`packages/tui/src/component/prompt/index.tsx:1174-1199`), but drops a
  failed prompt when anything was typed meanwhile (line 1187), treats every
  failure as a rejection, and does not pass a stable `id` from the TUI
  (`packages/client/src/solid/data.ts:1551` creates one per call), so a resend
  after a lost response can duplicate. Re-check before porting.
- The sync dedupe exists because `messageKey` is `time.created + id` and a
  re-stored message gets a new `time.created` from `createUserMessage`.

### Upstream integration checklist

- Locate each stable seam in the new upstream tree.
- Classify the customization as preserved, conflicted, superseded, or removed.
- Reverse any deliberate uncommitted patch before merging, then reapply its
  canonical patch afterward.
- Run `test/prompt/admission.test.ts` and `sync-hidden-messages.test.tsx`.
- Build through the host's canonical installer and verify the installed binary.
- Confirm protected services kept the same PID and start timestamp.
- Link a new timeline row to the current session record.
- Update `Last checked against upstream`.
