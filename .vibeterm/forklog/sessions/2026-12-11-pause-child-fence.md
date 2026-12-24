# Fence inherited pauses and their notices

## Identity

- Workday: 2026-12-11
- Session: [`ses_d9c42428affeUTFs9PY7ACBJPE`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d9c42428affeUTFs9PY7ACBJPE)
- Repository: `webapps/opencode`, integration branch `dev-nowaker`, managed branch `pause-child-fence`
- Upstream base: `006d837c50` (`v1.19.5`)
- Source result: `011a1a68f7`; verification helpers: `31ba91b380`, `f6f3fa4ebc`

## Request

> m1pro vt tui lister on entire ~/projects shows 15 paused sessions in violet (subtasks). But then, it's unclear which sessions are actually paused because there are no indicators. I checked the running one and it has some failed subs but unsure about pause. We don't even expose pause well for subs, which is a problem in itself. Can't really tell if some subs are paused or not. Maybe paused in theory, because they didn't have a running turn when pause got enabled? And then no indication of it? Can't tell. But needs a fix.

## Findings and change

- m1pro held 15 inherited records with no work left to resume: five children had never shown an assistant message, six had stopped normally, and four had failed or aborted. Each carried the same `no_routable_account` pause at 03:59:38.636Z. The root recorded a collector unpause at 04:02:32.085Z but the original pause notice landed at 04:03:58.036Z; eight residual child rows had a later modification time than the unpause notice.
- A child write now checks the root's exact pause timestamp and source under the same SQLite lock as release and preserves a separate child pause. A refusal parks only genuinely active descendant loops; an explicit tree pause still covers idle descendants. The note about an old pause cannot commit after it has been lifted or replaced, even when `chat.message` delays notice preparation.
- A later collector unpause at 08:00:10.038Z preceded the observation of zero inherited records. This session did not unpause, discard, archive, or otherwise write to the live m1pro sessions. The listing visibility work is separate in Vibeterm.

## Verification

- `bun run test test/session/pause.test.ts test/session/pause-refusal.test.ts`: 84 passed. At the rebased source, 16 focused pause and route-guard scenarios also passed. The final notice-race assertion ran again and passed after type narrowing.
- `bun run test test/server/prompt-admission.test.ts`: 7 passed after the fixture stopped waiting on a registry request before loading its local plugin. Both candidate and unchanged upstream had timed out before the test exercised admission.
- `bun run test test/session/pause-contention.test.ts test/session/prompt.test.ts`: 114 passed, one skipped, two failures. Both failures reproduced on unchanged base `015c3a223e` and are tracked separately; neither is specific to a pause fence. The focused candidate rerun passed the queued cancellation case and reproduced the baseline bash-output fixture failure.
- `bun run typecheck` in `packages/opencode` passed at `f6f3fa4ebc`. The push hook reported 30 of 30 typechecks successful. GitHub and GitLab `dev-nowaker` both reached `f6f3fa4ebc`; local `dev-nowaker` fast-forwarded without touching the local retry patch.
- Build and install: not performed in the source landing; no live process was restarted.

## Feature links

- [Pause a session](../features/2026-11-14-session-pause.md)
- [Park no-routable-account refusals](../features/2026-11-16-park-no-routable-account.md)

## Follow-up: retain foreground Bash output on cancellation

- The cancellation regression exposed a real ordering bug after its readiness check was fixed: generic cleanup wrote `Tool execution aborted` about 258 ms after TERM; Bash returned valid full output and a saved path after KILL at about 3 seconds. The child was reaped, but its late result could not replace the stored error.
- `cc5181fc1f` keeps the post-hook result for the exact started foreground Bash invocation. Cleanup can consume that result if the stream closes before delivery. Another tool's abort keeps its independent 250 ms deadline; Bash waits at most 5 seconds. A retry that never reuses the tool call leaves its receipt intact; reuse displaces the old receipt and preserves the new command, metadata and output together.
- `c3321eb826` keeps the separate local `shell.env` test independent of npm registry availability by substituting only the dependency installer. It still imports the real local plugin, runs the actual shell and checks the provenance it received. The unmodified test timed out after about 150 seconds on the control; the repaired fixture passed with offline environment variables unset.
- `c55aa13315`, test only: the test that cancels a turn with a second caller waiting (`packages/opencode/test/session/prompt.test.ts`) now waits until the first caller has read the held response and the second has joined its run, instead of sleeping 50 ms. It no longer creates a git repository.
- Verification on hania-arch: the real TERM-to-KILL regression went red to green; mixed generic abort, post-hook delivery and same-ID retry cases passed; prompt/processor suites had 141 pass, one skip, zero failures, and the shell/background/promotion suites had 55 pass, zero failures. The package typecheck passed. The suite reruns used `npm_config_offline=true`; the standalone repaired fixture did not require it. Provider retry tests control the stream rather than sending a request to a live provider.
- Feature records: [Foreground Bash finishes on native shell exit](../features/2026-11-30-bash-native-exit.md), [shell.env hook provenance](../features/2026-10-08-shell-env-message-id.md). No production restart or Portal change was part of this follow-up.
