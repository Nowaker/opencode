# OpenCode forklog

This directory is the tracked source of truth for local OpenCode behavior on
`dev-nowaker`. It answers two different questions through linked views:

- [A prompt goes out once, also when the session is ahead of the clock](./features/2026-12-28-answers-ahead-of-clock.md)
- [A slash command with a space after it runs](./features/2026-12-26-slash-typed-out.md)
- [The model, agent and command lists of a folder are kept, whichever answer comes first](./features/2026-12-28-location-lists-kept.md)
- [Listed questions show what became of them](./features/2026-12-25-open-question-marks.md)
- [Emoji such as ⚠️ keep their place under tmux](./features/2026-12-25-tmux-emoji-width.md)
- [A session keeps its history when it moves between Meridian account pools](./features/2026-12-24-pool-move-keeps-history.md)
- [`features/`](./features/) explains why each durable customization exists,
  where its stable seams live, and how its behavior changed over time.
- [`sessions/`](./sessions/) records what one coding-agent session did to which
  branch and upstream base, including verification, build, and install facts.

The cross-repository inventory and upstream PR monitor live in Vibeterm's
[`docs/opencode-patches/README.md`](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md).
That inventory links fork commits, development branches, source-work sessions,
upstream PR state, patch dispositions, and regression evidence. This README
governs feature/session provenance; the Vibeterm inventory governs the audit.

Track forklog changes only on `dev-nowaker`. Each coding-agent session gets
one unsquashed forklog commit per user workday, even when an upstream bump
carries every feature forward unchanged. That commit includes the full
`AI-Session-ID` trailer.

## Templates

- [`_feature.md`](./_feature.md) - one durable customization.
- [`_session.md`](./_session.md) - one coding-agent session and user workday.

## Mirror reconciliation

- On 2026-11-01 the user selected "Join the changes" in `qst_19536613d001Yjv25BcIFdzU7Z`, authorizing one history-preserving merge of GitLab `cb5b97652f` and GitHub `5b5c04ba81`. No commit is discarded or force-pushed.
- The merged tree retains the GitHub MCP OAuth/PKCE work and the GitLab UI, snapshot and compaction work. Automatic merging of the generated SDK keeps both `snapshot_oversize_bytes` and the external OAuth request/response fields.
- Combined verification before publication: 257 tests pass, 2 existing tests skip, 0 fail, with 1,621 assertions across 16 MCP, HTTP, compaction and snapshot suites. Typechecks pass in `opencode`, `client`, `sdk/js`, `tui`, `app` and `plugin`. Both client generators reproduce the merged artifacts without further changes.
- The user separately selected "Leave it as-is" for the Mac installation in `qst_1952af18f001w68gCo6xE3luZs`; this reconciliation does not authorize extra Mac verification downloads or a Mac runtime restart.
- Integrating session: `ses_e6b9f5c6effeX2U71zc5tix97F`; worktree branch: `reconcile-mirrors`.

## Active features

- Ended calls (`64616e7993`, `33d997936a`, `ef014e75fc`): recover completed tool results when a stream ends, stop on hosted-only stream failures, and keep the first send’s Meridian stages across SDK resends. The fourth commit, `8e64081e08`, is not included.
- To-do numbers (`eff385b240`): items keep their numbers, updates name only what changes, and the sidebar shows open items first. No database migration. Before installing this OpenCode version, install the Oh My OpenAgent change `ea4c6da96e` and the Vibeterm change `46593b2dbf`, or install them together with it. The older Oh My OpenAgent reminder errors on numbered items.
- [A plugin can add a reminder to one chat request after tool results](./features/2026-12-31-chat-request-tail.md)
- [A numbered question reference is one click target](./features/2026-12-30-indexed-question-links.md)
- [A session carries on by itself after a failed step](./features/2026-12-26-failed-step-carries-on.md)
- [A long prompt is priced by the model's own rates, and a fast one by fast rates](./features/2026-12-30-long-prompt-price.md)
- [A note that lands in a turn's last step waits for the next turn](./features/2026-12-24-queued-notes-wait.md)
- [What runs in the background is listed above the prompt](./features/2026-12-24-background-section.md)
- [A step says when Meridian left history out, and a compaction follows](./features/2026-12-23-omitted-history.md)
- [A title for a new session, before its first prompt](./features/2026-12-29-session-title-field.md)
- [A forked session keeps what asked for it](./features/2026-12-25-fork-names-its-maker.md)
- [The model is told how a failed bash command ended](./features/2026-12-28-bash-exit-code.md)
- [A process told to stop during a package install stops](./features/2026-12-29-stop-during-package-install.md)
- [What ChatGPT's safety filter refused is not sent again](./features/2026-12-30-chatgpt-refusal-is-final.md)
- [A failed step passes the model chosen in an unpause on to the prompt behind it](./features/2026-12-25-choice-after-failed-step.md)
- [A running plugin or MCP call spins, and a queued prompt names what it waits for](./features/2026-12-25-running-tool-visible.md)
- [What has the highest zIndex is drawn on top, also beside an empty `<Show>`](./features/2026-12-30-drawing-order.md)
- [An open session asks for its options only when one may have changed](./features/2026-12-31-options-asked-once.md)
- [The TUI loads lists when somebody needs them, not at every start](./features/2026-12-30-lists-on-demand.md)
- [A click on a row that was just rebuilt is no longer lost](./features/2026-12-30-click-rebuilt-row.md)
- [The text given with --prompt goes out once, where it was meant to](./features/2026-12-30-start-prompt-goes-out.md)
- [A tab opened in the background knows that nobody sees it](./features/2026-12-31-unseen-tab-focus.md)
- [The wheel over a tool call always scrolls the chat](./features/2026-12-29-wheel-scrolls-chat.md)
- [Parallel calls that end after a stop no longer throw](./features/2026-12-29-parallel-calls-after-stop.md)
- [The saved context of a summary is one line until it is clicked](./features/2026-12-28-saved-context-folded.md)
- [Two copy modes: as shown, or as if everything were expanded](./features/2026-12-27-tui-copy-modes.md)
- [A tool call and its output are one box](./features/2026-12-27-tool-call-box.md)
- [A chat.message hook can refuse one prompt, and the chat says why](./features/2026-12-11-chat-message-prompt-refusal.md)
- [A failed turn says what went wrong](./features/2026-12-25-turn-error-card.md)
- [Real sessions move to the other provider when an account pool runs out](./features/2026-12-29-real-sessions-switch.md)
- [A session leaves a provider that is running low before a turn](./features/2026-12-26-auto-switch-early-move.md)
- [A switched turn goes on after its own tool calls](./features/2026-12-25-switched-turn-goes-on.md)
- [Long sessions can switch to the other provider and come back](./features/2026-12-23-switch-long-sessions.md)
- [Text that starts left of the screen no longer hangs the TUI](./features/2026-12-25-text-left-edge-hang.md)
- [Temporary files go to $TMPDIR, on every machine](./features/2026-12-28-private-temp-folder.md)
- [Background notices that carry no marker in their text](./features/2026-12-26-background-notice-form.md)
- [A Claude fast mode step shows and costs the speed it really ran at](./features/2026-12-26-fast-mode-effective-speed.md)
- [The notice of /pause, /unpause and /discard says whether a person's key was proven](./features/2026-12-26-tui-pause-origin.md)
- [The notice of an unpause by a prompt says whether a person or a machine sent it](./features/2026-12-21-unpause-prompt-origin.md)
- [A Meridian capture model never becomes the model a new session starts on](./features/2026-12-30-capture-model-not-recent.md)
- [A failed compaction is tried again, then for the older part only](./features/2026-12-26-compaction-tries.md)
- [Input nobody typed leaves an open undo open](./features/2026-12-31-undo-stays-open.md)
- [A task interrupted from inside its own step runs its whole cleanup](./features/2026-12-31-interrupt-own-step.md)
- [A request sent while the server starts gets its answer](./features/2026-12-31-first-request-answered.md)
- [A stored command or /compact waits until a step answers it](./features/2026-12-23-stored-tasks-wait.md)
- [An agent or model picked by hand stays until a prompt is sent on it](./features/2026-12-24-hand-pick-stays.md)
- [TUI plugins can require() their own modules](./features/2026-12-23-plugin-require.md)
- [A very long session can be compacted](./features/2026-12-23-summary-request-fits.md)
- [A session back from an automatic switch is ordinary again](./features/2026-12-23-switched-session-home.md)
- [Claude gets the steps ChatGPT made in between](./features/2026-12-25-claude-full-history.md)
- [Stored session events count the excluded todo texts instead of repeating them](./features/2026-12-23-counted-todo-exclusions.md)
- [Closing a tab ends its file watchers before the worker](./features/2026-12-23-watchers-end-first.md)
- [Undo finds files under any spelling and keeps what it cannot place](./features/2026-12-23-undo-keeps-unclear-files.md)
- [A turn's stored diff holds the lines around each change](./features/2026-12-23-bounded-turn-diffs.md)
- [A returned prompt keeps its files, their labels and the caret in place](./features/2026-12-23-returned-prompt-files.md)
- [A turn that grew too large is summarized with its tools](./features/2026-12-23-overflow-keeps-tools.md)
- [An automatic switch carries failed and interrupted tool calls over](./features/2026-12-23-auto-switch-failed-calls.md)
- [A retry after a tool ran goes on in a new step](./features/2026-12-23-retry-after-tool-ran.md)
- [The model keeps the tool calls of a step that ended with an error](./features/2026-12-23-errored-step-tool-history.md)
- [Work a person ended stays ended, and work a pause cut goes on](./features/2026-12-23-ended-and-cut-turns.md)
- [Prompts and tools an interruption left behind are settled](./features/2026-12-23-interrupted-turn-followups.md)
- [A session update that leaves the metadata as it is doesn't write it](./features/2026-12-29-unchanged-metadata-not-written.md)
- [A Meridian restart pauses only what is at work](./features/2026-12-29-restart-pause-at-work.md)
- [An unpause releases only the subagents its own pause stopped](./features/2026-12-23-inherited-pause-identity.md)
- [Canceled, held and interrupted turns keep their prompts in order](./features/2026-12-23-canceled-and-held-turns.md)
- [A rejected permission ends the turn in a nearly full conversation](./features/2026-12-23-rejected-permission-ends-turn.md)
- [Only a button unpauses, and a cut-off status message opens whole](./features/2026-12-23-status-row-messages.md)
- [`key: value` text in the chat is colored as YAML](./features/2026-12-28-yaml-text.md)
- [A running turn reads queued prompts on its own model](./features/2026-12-22-queued-prompt-match.md)
- [A turn waits out a busy SQLite writer, and Stop still ends it](./features/2026-12-22-turn-waits-for-writer.md)
- [A route lists one MCP server's tools as opencode holds them](./features/2026-12-22-mcp-tools-route.md)
- [The file finder scans when searched, not on every file change](./features/2026-12-22-file-finder-on-demand.md)
- [Each directory's location services start once](./features/2026-12-22-location-services-once.md)
- [A prompt sent around a compaction takes the interrupted work over](./features/2026-12-22-compaction-prompt-takeover.md)
- [tui.json `agent_display` chooses how agent names draw](./features/2026-12-21-agent-display.md)
- [Settled history leaves memory once nothing shows it](./features/2026-12-22-bounded-offscreen-history.md)
- [Find goes to a message by its ID](./features/2026-12-22-find-message-id.md)
- [A TUI plugin can observe the person's own typing and scrolling](./features/2026-12-21-native-activity-observer.md)
- [Refreshing a project's worktrees writes only what changed](./features/2026-12-21-project-copy-refresh-writes.md)
- [A waiting prompt stays at the bottom, and its footer says when it was read](./features/2026-12-22-queued-prompt-order.md)
- [Open questions at the end of an answer are drawn as a list](./features/2026-12-22-open-question-list.md)
- [A turn goes on when its compaction fails](./features/2026-12-21-failed-compaction-turn.md)
- [Message actions button, compaction at a chosen message, and revert from a step](./features/2026-12-21-message-actions-compaction-cut.md)
- [A held SQLite writer no longer ends a run at a step's completion write](./features/2026-12-14-cleanup-lock-timeout.md)
- [A session's next-turn override runs the next prompt once on another profile](./features/2026-12-19-next-turn-override.md)
- [A whole test suite waits on the user's own machine while they use it](./features/2026-12-19-test-preload-user-machine-wait.md)
- [opencode reports its own errors to a Sentry-compatible DSN](./features/2026-12-20-error-report-dsn.md)
- [The loading screen names the startup work that is running](./features/2026-12-20-startup-progress.md)
- [Find in the current chat](./features/2026-12-19-chat-find.md)
- [Chat visibility: compact entries, quick controls and saved choices](./features/2026-12-19-chat-visibility.md)
- [A running TUI never writes outside its renderer](./features/2026-12-19-tui-stray-output.md)
- [Plugin tool args are decoded through their Zod schema](./features/2026-12-19-plugin-tool-args-decode.md)
- [A TUI plugin sets the composer's agent, model and variant](./features/2026-12-19-tui-set-profile.md)
- [A burst of OMO background-task reminders reaches the model once](./features/2026-12-19-omo-reminder-bursts.md)
- [A delivered prompt runs on its own or the session's profile](./features/2026-12-19-delivered-prompt-profile.md)
- [The TUI shows the prompt an automatic compaction continues with](./features/2026-12-18-compaction-continue-visible.md)
- [An instance boot finds global sessions to adopt before taking the write lock](./features/2026-12-18-project-boot-write-lock.md)
- [Guarded unpause refuses an archived session](./features/2026-12-17-unpause-refuses-archived.md)
- [The prompt always names the variant it runs with](./features/2026-12-25-prompt-variant-always-shown.md)
- [Default picked in the prompt is the model's default](./features/2026-12-25-default-by-name.md)
- [GPT turns requested as Sisyphus run as Hephaestus](./features/gpt-primary-agent.md)
- [A history read fetches message and part JSON only for rows the caches lack](./features/2026-12-17-history-read-cost.md)
- [Copied TUI text matches the screen, and a drag selects from any cell](./features/2026-12-17-tui-copy-fidelity.md)
- [Colors in answers](./features/2026-12-28-answer-colors.md)
- [Show and record what keeps a session busy, stage by stage](./features/2026-12-17-busy-stages.md)
- [Plugin and config package installs skip npm's audit](./features/2026-12-17-npm-install-no-audit.md)
- [build.sh builds one target from committed source without installing it](./features/2026-12-17-isolated-target-builds.md)
- [Unpause and prompt admission hold the shared write lock for a bounded number of statements](./features/2026-12-17-pause-write-lock-bound.md)
- [A prompt whose model cannot resolve fails visibly instead of wedging the session](./features/2026-12-17-unresolvable-prompt-model.md)
- [Markdown list editing in the prompt: backspace, tab and shift+tab](./features/2026-12-15-prompt-list-editing.md)
- [The prompt's advanced options modal](./features/2026-12-16-advanced-options-modal.md)
- [Priority and auto-switch behind an advanced prompt row](./features/2026-12-15-prompt-options-row.md) (inline expansion superseded by the modal)
- [One-turn agent, model and variant in prompt options](./features/2026-12-15-one-turn-prompt-profile.md)
- [Exact-owner abort and question routes](./features/2026-12-13-exact-owner-abort-question.md)
- [Unconfirmed prompts in the transcript and a truthful provenance expander](./features/2026-12-02-tui-prompt-acceptance-provenance.md)
- [Generated session titles: no leading label, no markup, the prompt as fallback](./features/2026-12-11-session-title-labels.md)
- [Homebrew's SQLite on macOS](./features/2026-12-08-homebrew-sqlite.md)
- [A running plugin tool shows its current phase](./features/2026-12-08-live-tool-progress.md)
- [MCP sign-ins stay bound to their server URL](./features/2026-12-03-mcp-auth-url-binding.md)
- [tool.definition can extend a built-in tool's JSON Schema](./features/2026-12-01-tool-definition-json-schema.md)
- [MCP OAuth callbacks shared by every process on the machine](./features/2026-11-25-mcp-oauth-shared-callback.md)
- [Attribute OpenCode v1 inference purpose to Meridian](./features/2026-11-24-meridian-inference-purpose.md)
- [Native v2 engine stop: seal admission for idle stop and restart](./features/2026-11-18-v2-engine-stop.md)
- [Shift+arrow in the prompt selects only the crossed cells](./features/2026-11-18-prompt-keyboard-selection.md)
- [The TUI's pick follows the session's latest agent, model and variant](./features/2026-11-18-follow-latest-selection.md)
- [Stacks for logged errors and records of survived ones](./features/2026-11-18-survived-error-records.md)
- [Native v2 composer observation and consistent startup selection](./features/2026-11-15-v2-composer.md)
- [Park no-routable-account refusals as a session pause](./features/2026-11-16-park-no-routable-account.md)
- [PAUSED and INBOX badges on held deliveries](./features/2026-11-16-held-delivery-badges.md)
- [Keep a fast command's output for readers that attach late](./features/2026-11-16-shell-late-output.md)
- [Live session output for plugins](./features/session-live-stream.md)
- [Archived sessions refuse new turns](./features/2026-11-14-archive-blocks-turns.md)
- [Pause a session after its current step and unpause it later](./features/2026-11-14-session-pause.md)
- [Editable input before the full v2 TUI loads](./features/2026-11-11-v2-early-input.md)
- [Migration-status polling through a v2 reconnect](./features/2026-11-11-v2-reconnect-status.md)
- [Send queued notes now](./features/2026-11-14-send-now.md)
- [Awaited v2 compaction summary completion](./features/2026-11-11-v2-compaction-summary.md)
- [Awaited plugin configuration on v2](./features/2026-11-11-plugin-configuration.md)
- [Native v2 plugin session and Job controls](./features/2026-11-10-v2-plugin-controls.md)
- [Atomic native v2 recovery guards](./features/2026-11-13-v2-recovery-guards.md)
- [Selected-agent request defaults on v2](./features/2026-11-13-v2-agent-request.md)
- [Anthropic Meridian provider clone](./features/2026-11-12-anthropic-meridian-provider.md)
- [Slow animation frames in an unfocused TUI](./features/2026-11-11-unfocused-redraw-throttle.md)
- [Keep the Kitty graphics query out of the tmux pane title over ssh](./features/2026-11-15-remote-tmux-graphics-probe.md)
- [Atomic session metadata merge on v2](./features/2026-11-10-v2-metadata-merge.md)
- [Durable v2 events and authenticated replay](./features/2026-11-10-v2-event-replay.md)
- [User-visible ignored synthetic notes on v2](./features/2026-11-10-v2-ignored-notes.md)
- [Separate opencode2 global storage](./features/2026-11-10-v2-storage-roots.md)
- [Guarded v2 fork and separate opencode2 installation](./features/2026-11-10-v2-foundation.md)

- [Pending PKCE isolation and Portal-owned MCP callbacks](#portal-owned-mcp-oauth-callbacks)

- [Run-owned test scratch](./features/2026-10-18-test-scratch-lifetime.md)

- [Per-run abort provenance](#per-run-abort-provenance)
- [On-demand search outside repositories](#on-demand-search-outside-repositories)
- [Inactive HTTP Directory Instances](#inactive-http-directory-instances)

- [Cooperative owner retirement](./features/2026-10-11-owner-retirement.md)

- [SQLite admission recovery and safe diagnosis](./features/sqlite-admission.md)

- [Unchanged message summary event suppression](./features/2026-09-26-summary-event-dedup.md)

- [Session replacement maintenance](./features/session-maintenance.md)

- [Global memory diagnostics](./features/2026-05-13-global-memory-diagnostics.md)
- [Message shape normalization](./features/2026-05-23-message-shape-normalization.md)
- [Interrupted assistant tail filtering](./features/2026-05-29-interrupted-assistant-tail.md)
- [Sync hot-path tuning](./features/2026-05-29-sync-hot-path.md)
- [Alternate provider clones](./features/2026-05-30-alt-provider-clones.md)
- [Compaction decision tracing](./features/2026-06-16-compaction-decision-tracing.md)
- [Strict global bus typing](./features/2026-07-21-global-bus-typing.md)
- [Retry-header delay cap](./features/2026-08-06-retry-header-delay-cap.md)
- [Native tool commands](./features/2026-08-08-native-tool-commands.md)
- [TUI streaming render throttle](./features/2026-08-25-tui-stream-throttle.md)
- [TUI transcript text clicks](./features/2026-11-21-tui-transcript-text-clicks.md)
- [Prompt input latency](./features/2026-08-31-prompt-input-latency.md)
- [Watcher inotify preflight](./features/2026-09-09-watcher-inotify-preflight.md)
- [OpenAI Meridian provider clone](./features/2026-09-27-openai-meridian-provider.md)
- [TUI composer read and part-preserving replace](./features/2026-09-27-tui-composer-read.md)
- [Tracked build script and vt version stamp](./features/2026-09-29-vt-version-stamp.md)
- [v1 database guard gate before install](./features/2026-10-08-v1-db-guard-gate.md)
- [Unmanaged install method for fork builds](./features/2026-10-02-unmanaged-install-method.md)
- [Agent lookup by configured name](./features/2026-10-02-agent-name-lookup.md)
- [Reopen opencode.log after an external rotation](./features/2026-10-03-log-reopen.md)
- [One-line "LSPs are disabled" in the sidebar](./features/2026-10-04-sidebar-lsp-disabled-oneline.md)
- [Keep the scroll position when a prompt is submitted](./features/2026-10-04-keep-scroll-on-submit.md)
- [Per-turn completion time and duration in the TUI](./features/2026-10-04-tui-turn-timing.md)
- [Pin the session title at the top of the sidebar](./features/2026-10-04-sidebar-pin-title.md)
- [Compact sidebar Context display](./features/2026-10-04-sidebar-context-compact.md)
- [Keep a scrolled-up reader's place in a long session](./features/2026-10-04-scroll-anchor.md)
- [Subagent screen with the session prompt and sidebar, runtime and state badge](./features/2026-12-15-subagent-screen.md)
- [Order, hide and drag session sidebar sections](./features/2026-10-04-sidebar-section-order.md)
- [A short side bar floats over the chat](./features/2026-12-28-sidebar-float.md)
- [Per-status MCP counts in the sidebar heading](./features/2026-10-04-sidebar-mcp-summary.md)
- [Todo counts after the sidebar Todo heading](./features/2026-10-04-sidebar-todo-summary.md)
- [Side bar headings select as text, and sections move by a grip or with ctrl](./features/2026-12-20-sidebar-heading-selection.md)
- [Color context usage and cost by thresholds](./features/2026-10-04-sidebar-context-colors.md)
- [Keep a completed todo list in the sidebar](./features/2026-10-05-sidebar-todo-completed.md)
- [Buttons that filter the side bar's to-dos](./features/2026-12-28-sidebar-todo-buttons.md)
- [Compact sidebar MCP rows without status text](./features/2026-10-04-sidebar-mcp-list.md)
- [Navigate the transcript by prompt, landmark and block](./features/2026-10-05-tui-block-nav.md)
- [Return to the scrolled-up position on messages_first](./features/2026-10-06-tui-home-return.md)
- [Choose which transcript entries show timestamps](./features/2026-10-06-tui-part-timestamps.md)
- [Show the provider and model id in message footers, the prompt and the model lists](./features/2026-10-06-tui-model-label.md)
- [Instant home and session prompt and early input at startup](./features/2026-10-06-tui-instant-prompt.md)
- [Show the session ID in the sidebar](./features/2026-10-06-sidebar-session-id.md)
- [Oh My OpenAgent's version below OpenCode's in the side bar](./features/2026-12-28-sidebar-plugin-versions.md)
- [Single-press session abort, /abort and immediate "aborting…" feedback](./features/2026-10-06-tui-session-abort.md)
- [Show and load the messages a long session hides](./features/2026-10-06-tui-history-crop.md)
- [Read and place the composer caret from a TUI plugin](./features/2026-10-06-tui-composer-caret.md)
- [Stop the file logger waking every second while idle](./features/2026-10-06-idle-log-flush.md)
- [Load the full provider catalog after the prompt is shown](./features/2026-10-06-tui-lazy-provider-list.md)
- [Keep a failed prompt instead of losing it, without sending it twice](./features/2026-10-07-tui-prompt-admission.md)
- [Show the turn's variant in assistant message footers](./features/2026-10-06-tui-footer-variant.md)
- [Answer prompts queued around /compact and resume the turn it cut](./features/2026-10-07-compaction-queued-resume.md)
- [Act on clicks on the shown agent, model, IDs, usage, files and todos](./features/2026-10-07-tui-click-controls.md)
- [Choose every message footer detail the same way, message ID included](./features/2026-10-07-tui-footer-elements.md)
- [Choose how much tool output shows before "Click to expand"](./features/2026-10-08-tui-tool-output-collapse.md)
- [Pass messageID to the shell.env hook](./features/2026-10-08-shell-env-message-id.md)
- [Editor-standard Home and End defaults](./features/2026-10-09-editor-home-end.md)
- [Revert messages without reverting files, shown at once](./features/2026-10-10-tui-revert-messages.md)
- [Apply a pending revert without starting a turn](./features/2026-11-01-apply-revert.md)
- [Unqueue a prompt waiting behind the running turn](./features/2026-10-10-tui-unqueue-prompt.md)
- [Delete a paste placeholder whole on word and line deletes](./features/2026-10-10-paste-placeholder-delete.md)
- [Configure when a paste is summarized and what its placeholder says](./features/2026-10-10-paste-summary-config.md)
- [Paste without a placeholder](./features/2026-10-10-paste-raw-key.md)
- [Grouped prompt undo and redo on ctrl+z / ctrl+shift+z](./features/2026-10-10-prompt-undo-history.md)
- [Open a paste placeholder's text by clicking it](./features/2026-10-10-paste-edit-dialog.md)
- [End every tool call that runs past a time limit](./features/2026-10-11-tool-call-time-limit.md)
- [Never delete a file whose earlier content the snapshot store lost](./features/2026-10-11-revert-keep-missing.md)
- [Log which process holds the SQLite write lock too long](./features/2026-10-11-sqlite-write-hold-log.md)
- [Machine provenance on messages and session execution](./features/2026-10-10-machine-provenance.md)
- [Syntax coloring in tool calls: bash, heredocs, file languages, tool input](./features/2026-10-11-tool-syntax-coloring.md)
- [Prompt start height, percentage sizes and home screen layout](./features/2026-10-12-home-screen-layout.md)
- [Deliver and settle TUI worker requests without startup races](./features/2026-10-12-tui-worker-error-reply.md)
- [tui.json decides over remembered runtime toggles](./features/2026-10-12-tui-config-toggle-precedence.md)
- [Markdown in submitted user messages and plugin-defined message blocks](./features/2026-10-14-user-message-markdown.md)
- [Read project config above the git root (v2 backport, fork-only)](./features/2026-10-15-config-walk-root.md)
- [Prompt history scoped to the session](./features/2026-10-15-prompt-history-scope.md)
- [ctrl+u deletes back to the line start, or the whole line](./features/2026-10-16-input-line-discard.md)
- [A paste dialog with cleanup and wrap options on every paste](./features/2026-10-16-paste-dialog-mode.md)
- [Transcript filter: choose which kinds of entries the transcript shows](./features/2026-10-16-transcript-filter.md) (hiding and remembered choices superseded by Chat visibility)
- [Send a turn past the composer from a TUI plugin](./features/2026-10-16-tui-prompt-deliver.md)
- [Record who requested a cancel on the aborted row](./features/2026-10-16-abort-requester.md)
- [Concurrent first open of a fresh database](./features/2026-10-16-fresh-db-concurrent-init.md)
- [Choose the running-turn animation: scanner or one-cell spinner](./features/2026-10-18-busy-indicator.md)
- [Let the compacting hook project the prior summary](./features/2026-10-18-compacting-hook-summary.md)
- [Expandable delivery provenance on user messages](./features/2026-10-19-delivery-provenance-view.md)
- [Snapshot cleanup repair, op timing and oversize warning](./features/2026-10-27-snapshot-housekeeping.md)
- [Fork a session in the background without leaving it](./features/2026-11-01-background-fork.md)
- [Send the model request while file snapshots run](./features/2026-11-01-async-snapshots.md)
- [Prompt external_directory for symlinks that resolve outside the project](./features/2026-11-01-symlink-external-directory.md)
- [Leave plugin serverUrl undefined without an HTTP listener](./features/2026-11-05-honest-plugin-server-url.md)
- [Let a plugin keep tool schemas behind the provider's tool search](./features/2026-11-07-tool-deferral-hook.md)
- [Skip the doom_loop ask for provider-executed tool calls](./features/2026-11-09-doom-loop-provider-executed.md)
- [Let a plugin take a click on the home footer's directory](./features/2026-11-09-home-directory-click.md)
- [Short directories, and a branch that opens on its forge](./features/2026-12-28-short-paths.md)
- [Tell the model about links, size, line endings and stale files](./features/2026-11-10-file-tool-metadata.md)
- [Wait for an index.lock another process holds in the snapshot store](./features/2026-11-10-snapshot-index-lock.md)
- [Choose when a running turn reads queued prompts](./features/2026-11-10-queued-prompt-timing.md)
- [A defer permission reply that fails only one ask](./features/2026-11-10-permission-defer-reply.md)
- [Run bash commands in the background and move a timed-out one there](./features/2026-11-10-bash-background.md)
- [Let a session fork be a child of another session](./features/2026-11-10-fork-as-child.md)
- [A background bash command survives the end of its opencode](./features/2026-12-24-bash-survives-restart.md)

## Session records

- [2027-01-01 what loads late or was sent before is not taken for a pick by hand](./sessions/2027-01-01-first-pick-loaded.md) - `d741ab64ca`: also, a prompt the server refuses gives back that its model was chosen by hand. Not installed yet.
- [2027-01-01 pop-ups of plugins follow `agent_display`](./sessions/2027-01-01-agent-names-in-pop-ups.md) - `aba2b1165b` to `b6e5fdc8f3`: a toast can say where it names an agent, and two places in `--mini` follow the setting. Not installed yet.
- [2027-01-02 a tab opened in the background knows that nobody sees it, replayed](./sessions/2027-01-02-unseen-tab-focus.md) - `5b1f7f3f09`: any input or resize ends the assumed state too, and overtakes a late answer. Not installed yet.
- [2027-01-01 a prompt goes out on the agent and model shown at Enter](./sessions/2027-01-01-enter-keeps-pick.md) - `0e8e987eea`, `377c236d72`: a Tab right behind Enter no longer moves the prompt to the other agent, and a model chosen there is for the next prompt. Not installed yet.
- [2026-12-31 a tab opened in the background knows that nobody sees it](./sessions/2026-12-31-unseen-tab-focus.md) - the first version and its measurement: 2.0 s of 18.3 s CPU less for a one-minute turn. Not merged.
- [2026-12-30 a thought without a time](./sessions/2026-12-30-reasoning-without-time.md) - `434ecb9d80`: a null `time` no longer crashes the TUI, a null `end` is no date in 1970. Not installed yet.
- [2026-12-30 the text given with --prompt goes out once, where it was meant to](./sessions/2026-12-30-start-prompt-goes-out.md) - `8bbd660777` to `ed794d2a3f`: sent as soon as OpenCode takes it and never by itself again, and into the session the TUI was started on. Not installed yet.
- [2026-12-30 Stop, ESC and compaction joined with the background set, stop by name and the undo](./sessions/2026-12-30-joined-build-merge.md) - `783336cc8b`, `c36b60a823`: one way to cancel for Stop and for a stop by name, and what else the two sides decide together. Not installed yet.
- [2027-01-01 an early request whose caller has hung up is dropped](./sessions/2027-01-01-abandoned-early-requests.md) - `370ac08452`: an abandoned event stream no longer keeps the server from stopping. Not installed yet.
- [2026-12-30 ESC around an automatic compaction, merged onto the Stop series](./sessions/2026-12-30-esc-compaction-merge.md) - `c4acad8ba3` and four small fixes: the nine merge points, and which rule each test guards. Not installed yet.
- [2026-12-23 history that Meridian left out](./sessions/2026-12-23-omitted-history.md) - `78dd713806` stores and shows how many old messages Meridian left out of a step, and compacts the session at the next one.
- [2026-12-30 a person's Stop ends the turn for good, merged onto linked resubmission](./sessions/2026-12-30-stop-series-merge.md) - `45efe5ee49`, `7041a92023`: 49 reviewed commits; which side decides about a prompt held for a subagent. Not installed yet.
- [2026-12-29 a command ended by a signal keeps its last output](./sessions/2026-12-29-signal-keeps-output.md) - `9befeb36d4`. Not installed yet.
- [2026-12-28 a failed bash command says how it ended](./sessions/2026-12-28-bash-exit-code.md) - `f1a3064268` ends the result of a failed command with its exit code or signal. Not installed yet.
- [2026-12-29 a click folds what find opened, everywhere in the chat](./sessions/2026-12-29-click-folds-what-find-opened.md) - `d00d23ef8a` gives commands, tool input and output, reads, written files, thoughts and error details the fold of the other labels. Not installed yet.
- [2026-12-24 a background bash command survives its opencode](./sessions/2026-12-24-bash-survives-restart.md) - `c5ad5c6c4a` leaves a background command running when opencode restarts or crashes, and the next opencode of its session follows it again: output, exit code, limit, cancel and one notice. Needs its opencode-tools and OMO halves. Waiting for review.
- [2026-12-28 a /compact at rest answers the prompt nothing has read yet](./sessions/2026-12-28-compact-keeps-unread-prompt.md) - on `compact-keeps-unread-prompt`: the prompt waits behind the summary, also after a restart before the compaction and when the summary fails, and a note keeps `noReply` in its stored message. Not landed or installed yet.
- [2026-12-28 the model lists search model and provider together](./sessions/2026-12-28-model-list-search.md) - `5e11b4903f` makes `/models` and the Next turn model list find words in any order, highlight them and follow `model_label`. Not installed yet.
- [2026-12-28 a command sent to the background says so in its call](./sessions/2026-12-28-background-command-in-chat.md) - `6aafa9890d` and `bde3f82010` show the command's ID, a Stop button and how it ended. Not installed yet.
- [2026-12-28 the saved context of a summary is one line until it is clicked](./sessions/2026-12-28-saved-context-folded.md) - `4ef8be75d5`, with `transcript.collapse_saved_context`. Not installed yet.
- [2026-12-27 copy modes and the tool call box](./sessions/2026-12-27-copy-modes-tool-box.md) - `8f2c8726eb` copies what the screen shows, or collapsed parts in full with `copy_mode`; `7fd44e7a1c` and `09d5980f39` draw a tool call and its output as one box. Not landed when written.
- [2026-12-28 a long prompt keeps the chat visible](./sessions/2026-12-28-long-prompt-keeps-chat.md) - `cd4432e8a8` keeps four rows of the chat above a prompt of any height where there is room, and the wheel scrolls a long prompt without moving the caret. Not installed yet.
- [2026-12-28 the chat says why a prompt was not sent](./sessions/2026-12-28-refused-prompt-in-chat.md) - `719efa3b94` keeps the reason in the chat in the look of a failed turn (`d4830bb835`); `433a43f06e` lets a plugin refuse a prompt with its own message. Not installed yet.
- [2026-12-11 a chat.message hook refuses one prompt](./sessions/2026-12-11-chat-message-prompt-refusal.md) - `5adb691d96`, here as `433a43f06e`.
- [2026-12-25 a failed turn says what went wrong](./sessions/2026-12-25-turn-error-card.md) - the box of a failed turn shows a title and opens the stored error, and a TUI plugin can word it through `api.turnErrors`. Not installed yet.
- [2026-12-28 a key for every option of the paste dialog](./sessions/2026-12-28-paste-dialog-keys.md) - `0369f5aad2`, `0624e7e1d7`. Not installed yet.
- [2026-12-28 a prompt says how long it waited](./sessions/2026-12-28-chat-entry-times.md) - `aa38d3f5bd`. Not installed yet.
- [2026-12-29 a clipboard program that quits early is a failed copy](./sessions/2026-12-29-clipboard-program-quits-early.md) - `a9a631b1b6` handles the broken pipe `xclip` leaves without a display.
- [2026-12-25 opening a session keeps its model, and Enter means what was typed](./sessions/2026-12-25-enter-means-the-command.md) - branches `open-keeps-bump`, `popup-submit` and `startup-draft-followups`: a model bump survives opening the session, and Enter on `see @foo` or `/one` no longer takes the closest match. The first has landed, the other two not yet.
- [2026-12-22 a prompt whose Enter came before the TUI had loaded](./sessions/2026-12-22-home-enter-unsent.md) - an Enter pressed while OpenCode loads ends in a sent prompt, a run command or a message, on the agent and model shown; Enter right after `/undo` sends nothing; a hand pick survives a permission. Installed as `1.19.6-vt-1398`.
- [2026-12-30 a capture model is never stored in recents](./sessions/2026-12-30-capture-model-not-recent.md) - `ff4af67679` keeps a model with `x-meridian-debug: capture` out of `model.json`'s `recent`, so a session without a model starts on the one used before it. Not installed yet; goes into the version after `fc47228218`.
- [2026-12-24 stored commands wait](./sessions/2026-12-24-stored-commands.md) - `6a99d6de60` runs commands and /compacts in the order they were typed, each once, and tells the person about one an older engine dropped. Reverted by `3efec95ac5`, because the model could run such a command twice; back with the fixes `f5e38ee502`, `d0f1d55cf2` and `0af06812b1`. Not installed yet.
- [2026-12-28 a paused session shows its pause whatever project it is filed under](./sessions/2026-12-28-paused-footer-other-project.md) - `6abfc3989b` takes the pause from the open session itself when the status list does not name it; `b94bfa238c` shows times below the prompt on the viewer's clock. Not installed yet.
- [2026-12-24 a person's pause wins, a hand pick stays, and the status row is safe to click](./sessions/2026-12-24-pauses-picks-status-row.md) - the reviewed work of three sessions put together, plus `ca7a9b5979`, which stops a clicked status message from crashing the TUI. Installed as `1.19.6-vt-1354-f5019b302d` on m4max, m1pro, m2pro and mini.
- [2026-12-23 summary requests that fit the model](./sessions/2026-12-23-summary-request-fits.md) - `d90e338280` sizes a compaction's request for the model, repeats a refused one smaller and compacts a session before its history is too large to summarize; a 4.9 MB history becomes a request of 1.69 MB.
- [2026-12-23 ESC during an automatic compaction ends the work](./sessions/2026-12-23-ended-compactions.md) - `1b9a01046c` marks a compaction that a person canceled with ESC, so their next prompt no longer gets "Continue if you have next steps" in front of it.
- [2026-12-23 stored session events stop repeating the excluded todo texts](./sessions/2026-12-23-counted-todo-exclusions.md) - `da7535de53` stores a count instead of Vibeterm's list of excluded todo texts in `session.updated` events; 20 updates of real coordinator sessions take 0.59 MB instead of 5.84 MB.
- [2026-12-23 closing a tab ends its file watchers first](./sessions/2026-12-23-watchers-end-first.md) - `ec175003dd` ends every `@parcel/watcher` subscription before the worker is terminated; a script that aborted in 26 of 60 runs no longer does.
- [2026-12-23 undo keeps files it cannot place](./sessions/2026-12-23-undo-keeps-unclear-files.md) - `e44fcbc0ae` undoes files listed through a symlink; `943c64ae7f` keeps and reports every file undo cannot tell the session made. Real sessions on mini and m2pro: every file right. Not installed yet.
- [2026-12-23 stored turn diffs stop holding whole files](./sessions/2026-12-23-bounded-turn-diffs.md) - `011457a5b2` stores 3 context lines instead of whole files on user messages and in their events, at most 1 MiB per message; a one-line change in a 2.8 MB file takes 1,055 bytes instead of 2.86 MB.
- [2026-12-23 a button that unpauses and status messages that open whole](./sessions/2026-12-23-status-row-messages.md) - `a267ba1298` leaves unpausing to a **/unpause** button below the prompt; a click on a status message cut off with `…` opens it whole to read and copy. Not installed yet.
- [2026-12-22 idle TUIs stop paying for fff's file watcher](./sessions/2026-12-22-file-finder-on-demand.md) - `41f825d4c2` turns fff's watcher off and rescans when a search finds the index over 2 s old; `45c170ae05` creates the finder on first search; `35c1e88150` starts each directory's location services once instead of twice. Idle CPU in opencode-tools on mini 5-10% of a core before, 3-6% after; pr-queue 19 not filed.
- [2026-12-19 the wait for a Meridian answer split into Meridian's stages and the model's](./sessions/2026-12-19-meridian-timing.md) - `f61f85b6e4` sends `x-request-id` on every Meridian request, records it as `requestID` on `llm.request` and in `meridianRequestIDs`, and turns Meridian's `Server-Timing` into `meridian.*` spans under `llm.wait` with `llm.model` and `llm.upstream.derived`; `e7697f15d5` reads a Claude stream's `: meridian-server-timing` comment; the TUI says `waiting for meridian`, then `waiting for model`. With Nowaker/meridian `cd507fc4`; in vt-1025/1027 on mini, hania-arch and m4max. Follow-up 2026-12-22: `d40ccedef6` lays the header's and comments' stages end to end when they arrive together, `47db412ca7` makes the blocking-attribution tests independent of host speed.
- [2026-12-21 opencode reports its own errors to GlitchTip](./sessions/2026-12-21-error-report-dsn.md) - `25903a3c70` reports opencode's uncaught exceptions and unhandled rejections to `OPENCODE_ERROR_REPORT_DSN` with the rules of Vibeterm's own reporter; `8926e29795` reports survived ones as errors; opencode-tools `88efae4` points managed tabs at the machine's GlitchTip. vt-1025 on mini, hania-arch and m4max; pr-queue 100 holding.
- [2026-12-19 the session's next-turn override, engine to TUI and catalog](./sessions/2026-12-19-next-turn-override.md) - the authoring session: owner route and admission (`5adda46b22`, `f416177278`), the one-turn sticky fix (`668590b0fe`), the TUI wiring (`078e45c8ea`), the opencode-tools `session.nextTurn` catalog row and end-to-end test, and the review follow-ups up to `1db7f46a42`.
- [2026-12-19 next-turn override, composer and carried branches landed](./sessions/2026-12-19-next-turn-landing.md) - reviewed and landed the re-ported composer (`5431bf25e8`) and `next-turn-admission` with the advanced options modal and one-turn profile it carried, plus the author's follow-ups and the queued-note ticket fix, as `8fd2416534`; fixed a turnless input using up the override (`dc716c2630`). vt-949 on hania-arch and mini; live demo on hania-arch.
- [2026-12-19 delivered prompts ran on the last typed profile](./sessions/2026-12-19-delivered-prompt-profile.md) - `projectTurnHistory` projected every Vibeterm delivery onto the newest typed prompt's profile; `76fe8179d4` runs a delivery on its explicit profile and plain deliveries, derived notices and pending automatic compactions on the session row. `aff13c832e` runs a non-GPT prompt to Hephaestus as Sisyphus; `0f755efb2f` lets Sol at medium and high take the reverse swap to Sisyphus. vt-885 on mini, hania-arch and m4max. Later the same workday: `181a682ffa` answers an approved action's receipt with its waiting prompt, `07f983c2ec` releases a hung tool call's owner admission, `3d96a94cf1` gives cybersec preservation its own allowlist (with opencode-tools `47c865c`), `8891b92495` sets the agent with the model through PATCH, and `60490bd46c`, `2da61ad02c`, `c700047152` repair and speed up tests; vt-905 on mini, hania-arch and m4max. In the evening: `60a7a326c1` keeps the prompt textarea under its listener limit, `27fe0e082e` keeps warnings and stray output off the TUI's screen, `8752c941b3` lets OMO's prompts fill a task child's missing profile, and `91b7565815` bounds approved-action test waits.
- [2026-12-18 repeated drag-copy above Todo](./sessions/2026-12-18-sidebar-repeat-copy.md) - a small sideways move from the blank sidebar row no longer steals the next drag. The m2pro PTY reproduced alternating copies on vt-878 and verified four consecutive copies from candidate source.
- [2026-12-18 instance boots and BEGIN waits blocked m4max's event loop on the write lock](./sessions/2026-12-18-write-on-read.md) - every instance boot's `Project.fromDirectory` adopted global sessions with an UPDATE that read the directory's 13k rows under the write lock (13-17 s holds); `3378564fb9` lists them by index first. `e3dd449ef6` stops a retried BEGIN waiting out busy_timeout on the thread (blocks of 4-26 s). `9c6fe1d903` narrows a block's blame window; vt-875 on the mini. Follow-up `7d9d696ef8`: on vt-876/878 the status poll's reads were small, but a statement was blamed for blocks it filled under a fifth of; it is now blamed only for a block it mostly filled; vt-881 on the mini.
- [2026-12-18 per-plugin SDK clients made Vibeterm refuse every question answer](./sessions/2026-12-18-shared-plugin-client.md) - `b3eddebf90` gave each plugin its own `createOpencodeClient`, so OMO's continuation-consumer registration (keyed by client) was never found by Vibeterm's question admission and every answer to a session tab failed; `bed8cd9b85` restores one client per instance and drops the caller tag; vt-870 on the-destroyer-sawyer.
- [2026-12-18 GPT primary-agent enforcement](./sessions/2026-12-18-gpt-primary-agent.md)
- [2026-12-17 session.status plugin events and SessionPause.list blocked m4max's event loop](./sessions/2026-12-17-status-block.md) - `GET /session/status` (66k calls in 7 h) read every paused row's metadata per call; `3db07e471e` answers from a `data_version`/`total_changes()` probe and re-reads only `$.pause` through `vt_session_paused_idx` (m4max read p50 58 ms / 464 KB -> 4.4 ms / 88 KB). The `plugin.event session.status` blocks were waiters blamed for someone else's block; `645b30883a` names the holder from 10 ms JSC stack samples and `js.sync`; vt-862 on the mini.
- [2026-12-17 history reads re-parsed every message's diff JSON](./sessions/2026-12-17-history-read-cost.md) - OMO's `GET /session/:ses/message` polling and each turn's history scan re-ran the `summary.diffs` projection and re-read every part on each page; `cf6e8e698a` reads keys first and JSON only for cache misses, revert cleanup reads only the reverted tail, and the turn summary's reply query is bounded by the prompt's time; a repeat 512-message page of the 16k-message session: 27 ms and 6.2 MB -> 2 ms and 0.1 MB.
- [2026-12-17 the live stage of a busy session](./sessions/2026-12-17-busy-stages.md) - `806dec6687` opens a nested span for every logical piece of work, carries the stage on `session.status`, shows it beside the TUI spinner, serves `/global/busy` and writes a per-process busy-state file that opencode-tools `64cef96` reads into the stuck detector and `[info]`; vt-843 on the mini.
- [2026-12-17 unpause held m4max's shared write lock for up to 78 s](./sessions/2026-12-17-unpause-write-lock.md) - one transaction walked every subagent's inherited pause and, for a composer selection, read the whole history; `e013116e27` clears only the root under the lock, releases children one short transaction each and reads history before the lock; largest transaction 569 -> at most 80 statements in the regression fixture; not installed.
- [2026-12-17 managed Meridian data-route trust](./sessions/2026-12-17-meridian-route-trust.md) - exact Claude-to-GPT replay and Opus return through the managed proxy, while keeping the management address separate.
- [2026-12-17 a prompt on an unresolvable model wedged the session](./sessions/2026-12-17-unresolvable-prompt-model.md) - `b6bcbdd251e` answers such a prompt with its `Model not found` error so later prompts run; producer fixed in the OMO fork.
- [2026-12-14 composer queue transcript](./sessions/composer-queue-inbox.md) - unread API-queued prompts show INBOX and keep raw provenance behind expansion; exact Mini receipt at `8d9e1a4145`.
- [2026-12-11 session titles from the prompt when the answer is only markup](./sessions/2026-12-11-session-title-markup.md) - the tool-less title model wrote tool calls as text (`<invoke_tool>`, `<function_calls>`); `c52657c024` skips markup-only lines and names the session from the first prompt line after its Vibeterm head; three sessions renamed.
- [2026-12-11 generated session titles without a leading label](./sessions/2026-12-11-session-title-labels.md) - `e45de5ba816` strips `Title:`-style labels and wrappers from title model output; 12 sessions renamed.
- [2026-12-10 prevent divergent v1 session histories](./sessions/2026-12-10-execution-home-guard.md) - bound execution home at pre-write admission, structured HTTP refusals, and the draft-preserving TUI plugin hook; baseline and candidate evidence recorded separately.
- [2026-12-10 pause reasons as sentences](./sessions/2026-12-10-pause-reason-sentences.md) - every pause reason the engine writes says who paused the session and why (`e498e21af2`), alongside opencode-tools `5e7d075` for Vibeterm's own writers.
- [2026-12-09 paused copies on m4max: orphaned inherited pauses, slim refusal](./sessions/2026-12-09-pause-orphans-slim-refusal.md) - of 220 paused rows on m4max none was a missed auto-resume at its home; 14 subagents kept a pause inherited from an unpaused root, which `f4ee781369` lets the root's unpause clear; `e1590604d9` keeps a summary of the provider error in a refusal park; not built or installed.
- [2026-12-08 pause reported before its step's snapshot parts](./sessions/2026-12-08-pause-after-step-parts.md) - `markPaused` ran before the step's background snapshot work wrote the step-finish snapshot and patch, so a session transfer waiting for `paused` failed verify on a late patch; `cae7051a7d` waits for that work first (bounded at 2 minutes) at the step boundary, a turn's own end and an idle pause; vt-755 on m4max with a live `opencode.db` check.
- [2026-12-03 MCP sign-in deleted a second after it was made](./sessions/2026-12-03-mcp-auth-url-binding.md) - a tab whose project config still used the retired `/sse` URL re-registered on every Portal sign-in, refreshed the `/mcp` tokens with its new client and deleted them on `invalid_grant`; `802b8798910` binds credentials to their URL and invalidates only what was used; vt-752 on Mark's Mac.
- [2026-12-02 v1 Meridian inference-purpose audit readback](./sessions/2026-12-02-meridian-inference-purpose.md) - `3dd5a598e5` labels v1 inference at the exact opt-in Meridian endpoint; retains the loopback and cleartext proxy verification with its limits.
- [2026-12-01 paused background subagents survive engine replacement](./sessions/2026-12-01-parked-subagent-resume.md) - `2ef919ec85` lets the owner seal with parked waiters, then resume stopped background work and report the result after replacement. Vibeterm counterpart `ea9743bd0`; original vt-745 on desktop and m4max, with a December 21 isolated source recheck.
- [2026-12-01 retire through an open dialog and shell mode](./sessions/2026-12-01-retire-through-dialog.md) - `seal()` seals over an open dialog without closing it, `replace()` restores a shell-mode draft, and `syncing` is reported before `dialog`/`shell`, so neither holds a Vibeterm restart; source `1fd7d0c7bd`, opencode-tools `c112684`; vt-743 on both hosts.
- [2026-11-27 snapshot preflight and store liveness](./sessions/2026-11-27-snapshot-preflight.md) - cap a locked diff, let timed-out tools proceed without file undo, and separate queue wait from lock hold. Compiled held-baseline, locked-diff and natural controls passed; source landed as `fb97c606d4` on both mirrors.
- [2026-11-27 MCP manual sign-ins finished by the browser callback](./sessions/2026-11-27-mcp-oauth-manual-callback.md) - dh-panel-context still failed from Portal: its manual flow's callback reached no waiter and an unfinished manual flow refused later Portal starts; `93993bfd5d` makes a manual start wait for its own browser callback, lets an external start replace it, and keeps a sign-in's transport across connects; vt-634 on this Mac.
- [2026-11-26 W1 Bash job controls and cancellation receipts](./sessions/2026-11-26-bash-job-controls.md) - native TUI same-process handoff, bounded readiness and line notices, and compiled paired cancellation inbox-admission proof; landed as `564dd3cc30`, desktop vt-625.
- [2026-11-26 native installs](./sessions/2026-11-26-native-install.md) - m4max v1 vt-617 with the retry patch preserved; desktop and m4max v2 vt-58 with 13/13 pre-swap and installed-path probes on each host.
- [2026-11-25 MCP OAuth callbacks shared by every process](./sessions/2026-11-25-mcp-oauth-shared-callback.md) - a Vibeterm warm spare held `127.0.0.1:19876` and refused other tabs' sign-ins; `74e6e381562` adds a per-machine callback registry so the port holder forwards, lingers and hands over, and stops `startAuth` binding the port; opencode-tools `ba272b4ee` joins vibeterm-api; vt-614 on this Mac with an installed two-process check.
- [2026-11-25 native v2 audit follow-up](./sessions/2026-11-25-v2-audit-followup.md) - streamed tool arguments, CLI config reload receipts, per-directory plugin watches, and two client test/codegen fixes, with historical verification and its limits.
- [2026-11-21 preserve HEIF attachments](./sessions/2026-11-21-heif-attachments.md) - `67040ca8c6` and `2404423cda` preserve original HEIC/HEIF in v1 sessions and send a separate JPEG to image-capable models when conversion is available; verified on desktop `vt-583`.
- [2026-11-21 TUI transcript text clicks](./sessions/2026-11-21-tui-transcript-text-clicks.md) - six v1/v2 commits for plugin-owned transcript clicks, with renderer, isolated tmux and install coverage.
- [2026-11-25 native v1 Phase 2 cross-provider switching record](./sessions/2026-11-25-cross-provider-switch-phase-two.md) - GPT-origin same-step continuation, bidirectional dispatch fences, exact idle return and November 22 verification and installation.
- [2026-11-21 plugin tool import extension](./sessions/2026-11-21-plugin-tool-import-extension.md) - `packages/plugin/src/tool.ts` imported `"./index"` under `nodenext`, so the plugin typecheck failed (TS2835) and the GitHub pre-push hook refused `dev-nowaker`; now `"./index.js"`; `5f86d0f260`; plugin typecheck clean, hook 30/30.
- [2026-11-20 native v1 Phase 1 cross-provider switching](./sessions/2026-11-20-cross-provider-switch.md) - exact Claude-origin switching and verified return; preserve the refusal park when evidence, owner, or candidate checks fail.
- [2026-11-19 resume a paused v1 turn with the composer selection](./sessions/2026-11-19-unpause-composer.md) - manual TUI slash and footer actions resume the actual waiting prompt with the current pick, without changing automation behavior; 24/24 isolated real-TUI checks and a scratch build.
- [2026-11-19 W28 engine stop capability](./sessions/2026-11-19-v2-engine-stop-capability.md) - advertise `/api/info` support for the seal; desktop vt-52 passed all 13 pre-swap probes and a separate check from the installed executable.
- [2026-11-18 W1 v2 engine stop](./sessions/2026-11-18-v2-engine-stop.md) - W24 seals engine admission for idle stop and force restart (`2f2c119414`); W24b fences the remaining owners (`fbf2fbe0fd`, desktop vt-51). The separate W28 fix supplies the missing capability advertisement.
- [2026-11-18 W1 prompt keyboard selection](./sessions/2026-11-18-prompt-keyboard-selection.md) - shift+arrow in the v1 prompt selected one cell too many (OpenTUI 0.4.5 reuses cell-inclusive mouse selection); the prompt renders a boundary-selection `TextareaRenderable` subclass and the instant startup editor stops copying the old rule; `b08907771b`; vt-556 on desktop; upstream `v1` branch `selection-boundary-v1` (`7c9c67ee2a`), pr-queue 14.
- [2026-11-18 atomic prompt admission and pause handoff](./sessions/2026-11-18-atomic-prompt-admission.md) - save the prompt, its parts and any pause hold before acknowledgement; queue the atomic-write fix for upstream `v1`.
- [2026-11-18 bounded assistant Markdown](./sessions/2026-11-18-bounded-assistant-markdown.md) - avoid OpenTUI buffer allocation failures on resume; verified on desktop with the original 100-message window.
- [2026-11-17 W1 cold-submit continuation](./sessions/2026-11-15-native-tool-deferral.md#cold-submit-contract-and-verification) - extend the existing composer record with source `24042aa0df`, 32 tests / 160 assertions, both independent vt42 installs through 12/12 probes and W15's once-only successful cold-draft delivery; CR focus/catalog metadata remains unavailable, so the original vt41 timeout's cause remains unproven. [Current feature contract](./features/2026-11-15-v2-composer.md#cold-submit-behavior).
- [2026-11-16 `ses_e1bb77423ffeFABSFtCGeavd1T`](./sessions/2026-11-16-shell-late-output.md) - the bash tool returned "(no output)" for fast commands: Node and Bun drop a child's unread pipe output on exit, and the spawner's streams were lazy; every output pipe is now buffered from launch (`1a4cba2fbef`); vt-511 on m4max, vt-512 on desktop; upstream `v1` head `keep-late-output` (`7f1c045d29f`, backport of #46463 plus the ShellTool reader join), pr-queue 10
- [Opt-in session live streaming](./sessions/session-live-stream.md) - atomic plugin snapshots, selected vibeterm-api SSE, exact OFF/write and directory-alias proofs; source published on both mirrors and m4max installed, with linked owners for desktop, app and performance acceptance.
- [2026-11-15 `ses_e215062b9ffe020IfGlqnRnuPu`](./sessions/2026-11-15-remote-tmux-graphics-probe.md) - opencode in a tmux pane that inherited `SSH_*` set the pane title to the Kitty graphics query (`Gi=31337,...`): OpenTUI 0.4.5 ignored `TMUX` in auto remote mode and sent the query unwrapped behind the instant prompt; the 0.4.5 patch forwards the multiplexer keys in ssh/mosh sessions (OpenTUI native fix `f25ffe29`, upstream branch `fix/remote-tmux-graphics-probe`); `9973164c6c`; vt-501 on desktop, vt-502 on m4max, title kept in both tmux configs
- [2026-11-15 W1 native tools and composer input](./sessions/2026-11-15-native-tool-deferral.md) - reviewed request-local tool deferral, captured alias execution and native provider replay; source `99ff4b4cc4` published on both mirrors and independently installed as vt-37 through 12/12 native gates and all 11 compiled behavioral scenarios on each host, with protected-runtime and eligibility evidence limits retained. The same record covers optional read-only final-composer observation, lossless native admission/paste and consistent startup/final selection through `c35a0aa713` to `b771d83a6a`, independently installed as vt-41 on both hosts with 12/12 native gates and both original selection/composer proof scopes. Historical failures, old-snapshot informational GAPs, isolation limits and the hook-dispatcher publication correction remain explicit.
- [2026-11-14 `ses_e253782a5ffez6LfRkjLK0bav8`](./sessions/2026-11-14-v2-build-shared-bun-cache.md) - `build.sh --v2`'s isolated install used a private Bun cache in the scratch it deletes, so each build left ~12.4 GB of unshared `node_modules`; the install step now gets the caller's `BUN_INSTALL_CACHE_DIR` (else `$HOME/.bun/install/cache`) while every other root stays isolated; `4cd4357861`; scratch install: 0 downloads, every file link count 7+.
- [2026-11-14 W1 startup waiting and installed wordmark](./sessions/2026-11-14-v2-startup-wait.md) - exact explicit-server and reserved-Session readiness with lossless failed-startup terminal recovery; reviewed `5321` independently installed as vt-36 through 12/12 gates on both hosts, desktop 14/14 and Mac acceptance with async zero-contact help controls, corrected 44/100-column wordmark, retained c9 controller demonstration, mail repairs and explicitly retained denied scratch.
- [2026-11-14 W4 desktop and Mac qualification](./sessions/2026-11-14-v2-early-input.md) - installed vt-33 passes eight visual, six controller and eight Mac compiled cases; one Mac timing campaign passes forty current first-input ledgers with history/HTTP and historical-byte caveats retained. The real early-logo correction is published for W1's next shared gated build; host release, guard publication, fingerprints and cleanup remain explicit.
- [2026-11-14 `ses_e26c25ca4ffeYUicqdusaViOJa`](./sessions/2026-11-14-session-pause.md) - `/pause` (keybind `session_pause`, fork `alt+p`) lets the running tool and response finish and stops at the step boundary; calls asked for afterwards are kept as `pending` + `metadata.deferred`; `/unpause` runs them in order and continues, `/discard` answers them "not run"; held automated input, subagent tree, durable across restart; `POST /session/:id/pause|unpause|discard`, `paused` on status, `session.pause.updated`/`.released`; `d634b67a9be`, `e60728ae6eb`, `05d3e55825c`; vt-486 on m4max
- [2026-11-13 W4 Phase 2](./sessions/2026-11-13-v2-early-input.md) - full default-TUI early input and reconnect-status recovery; reviewed source, native desktop/Mac delivery, distinct first-input/readiness evidence, eight visual cases and controller proof.
- [2026-11-14 `ses_e26c1f916ffeAFy8f2KwrZeJMN`](./sessions/2026-11-14-send-now.md) - "Send now" on a queued note starts one turn that reads every unread note without rewriting or re-iding them (`POST /session/:id/send-now`, 409 busy/empty/paused, TUI first action); vibeterm-api pass-through and session-sync fired-note test in opencode-tools `441001ab6`..`9dee766d4`; `0b31166e059`, vt-481 on both hosts
- [2026-11-13 W13](./sessions/2026-11-13-v2-compaction-summary.md) - awaited experimental compaction summary completion, generation/cutoff identities, local stop filtering and prior-summary projections; native ledger reader remains W10-owned.
- [2026-11-11 W12, delivered November 13](./sessions/2026-11-11-plugin-configuration.md) - awaited mutable plugin configuration before native consumers; source approved, published to both mirrors and installed as vt-15 through 12/12 gates on desktop and m4max; native controller demo passed, W10 consumer acceptance pending.
- [2026-11-13 W1 delivery](./sessions/2026-11-13-v2-plugin-controls.md) - native forks, notices, durable messages, cancellation, synthetic append, metadata, forms, Job results, permission replies, effective selection, agent request defaults, reader cancellation and atomic recovery guards; followed by ordered prompt text, scoped browser attachment and native default variants. Both hosts independently install c9ab8c9f1b as vt-33 through 12/12 gates and pass installed behavior witnesses; the record retains earlier version attribution, review corrections and owned cleanup.
- [2026-11-11 `ses_e3b66e073ffeBjngD0B2e6LCl8`](./sessions/2026-11-11-bash-event-order.md) - a background bash command that exited while its start was still being announced published `shell.background.exited` before `.started`, so OMO's running-jobs ledger kept 11 finished jobs and their tabs never parked; Exited now waits for Started; `081451095b`, merged `34bccf2103`; vt-459 on desktop and m4max with the retry cap.
- [2026-11-11 `ses_e37b26ea1ffeyDu2wQLAdY0TmV`](./sessions/2026-11-11-turn-end-held-order.md) - under `queued_prompts: "turn_end"` a held prompt or note was sent in its stored place, inside the ended turn, so the follow-up request ended with the turn's own answer and the model said the note "arrived empty"; held input now goes after that answer (`answerAfterTurn`); `ed9e8785a9`, merged `85466d15f4`; vt-449 on desktop with the retry cap.
- [2026-11-11 `ses_e3b66e073ffeBjngD0B2e6LCl8`](./sessions/2026-11-11-fork-context.md) - `session.fork` takes `history: "context"` (only what the next turn reads) and zeroes every copy's cost and tokens, so a fork subagent of a long session starts small and is not counted twice; installed vt-452 on desktop and m4max.
- [2026-11-11 `ses_e3b66e073ffeBjngD0B2e6LCl8`](./sessions/2026-11-11-bash-exit-duration.md) - a background bash exit notice reports the process's own run time (spawn to exit) instead of the time from the tool call to the event; installed vt-445 on desktop and m4max.
- [2026-11-10 `ses_e38278d63ffeEgUW2xNFxMfVpm`](./sessions/2026-11-10-tail-wake.md) - a prompt or OMO background-task notice stored after a finished turn's last history read, while the run still waited for its snapshots, joined the run and got its old answer, so nothing answered it; a joined run now runs again unless it read or unqueued the prompt (`Runner.ensureRunning` `again`, `SessionPrompt` `unread`), for `next_step` and `turn_end`, noReply notes still start nothing; `a048180f1c`, merged `c83a1896e7`; vt-441 on desktop and vt-442 on m4max with the retry cap.

- [2026-11-10 W4 session](./sessions/2026-11-10-v2-patches.md) - durable event persistence, authenticated replay, ignored synthetic notes, isolated opencode2 storage and the atomic metadata merge follow-up.

- [2026-11-10 W1 session](./sessions/2026-11-10-v2-foundation.md) - pin `v2-nowaker` to v2.2.7, refuse v1 databases before writes/migrations, add isolated `--v2` installer on `dev-nowaker`, publish both branches to both mirrors and verify desktop `opencode2`; m4max's build is coordinator-owned while offline.

- [2026-11-10 `ses_e38409895ffeKcmQCC8COa4Jok`](./sessions/2026-11-10-defer-search-permission.md) - every GPT explore child died with "Deferred tools require tools.tool_search" from 2026-11-07: the agent permission filter in `LLMRequestPrep` stripped `tool_search` from an agent denying `*` while its allowed deferred tools kept `defer_loading`; permissions now never strip `tool_search`, which goes only when nothing is deferred; `2c4bd2a36a`, merged `cead509aa0`; vt-436 on both hosts with the retry cap.
- [2026-11-10 `ses_e3b66e073ffeBjngD0B2e6LCl8`](./sessions/2026-11-10-bash-background.md) - `bash` runs a command in the background (`run_in_background`), moves a foreground command still running at its timeout there instead of killing it (not a bare `sleep`; `bash_background.on_timeout` "kill" restores the kill), stops a background one after `bash_background.timeout` (30 min, `false` = none), publishes `shell.background.started`/`.exited`, and `POST /experimental/background/{jobID}/cancel` stops one; a turn cancel leaves bash jobs alone; `5cc30c46fb`, merged `590273f5aa`; OMO `4d3effdffe` reports each exit and stops `bash_` ids; opencode-tools sets the 2 h limit; vt-429 on both hosts with the retry cap. Then `session.fork` takes `parentID`, `title` and `permission`, so a fork can be a child session (OMO `e16f44cb88` `task(subagent_type: "fork")`); `db917f0795`, merged `da55aead00`; vt-432 on both hosts with the retry cap.
- [2026-11-10 `ses_e3b33afadffe7NYeYU6qMrEk6L`](./sessions/2026-11-10-queued-prompt-timing.md) - a running turn already read prompts and notes stored during it before its next step (upstream v1 too); added `queued_prompts` ("next_step" default, "turn_end" holds them to the turn end), the TUI QUEUED badge from what the turn read plus "read mid-turn", tests and docs; `68e4a9e291`, merged `3233e3566e`; opencode-tools `2205df613b2` pins the Vibeterm default and fixes the vtps/vtns wording; vt-426 on both hosts with the retry cap.
- [2026-11-10 `ses_e3b76f3eaffe6Ydg2S8MTeZa64`](./sessions/2026-11-10-permission-defer-reply.md) - `defer` permission reply: fails only the answered request with its message verbatim, no "user rejected" prefix, no cascade to the session's other requests, and a deferred `doom_loop` ask fails only the repeated call; `8940e84418`, merged `365d0a3b4d`; vt-416 on both hosts with the retry cap. opencode-tools `03c41af7d16`: the broker defers with it, and the spawn plugin answers every `doom_loop` ask in-process.
- [2026-11-10 `ses_e3b5c833cffeNAR8nbTGc9S6Gx`](./sessions/2026-11-10-file-tool-metadata.md) - file tools tell the model about links (`<symlink>` with real path and repo scope, listing arrows, `(missing)`), byte size, non-LF line endings and BOMs; writes through links name the real path, dangling links are refused; a per-session stale-read guard with Claude Code's wording; `e563b42081`, merged `9911a26b09`; upstream twin `c22174c762` on `file-metadata-upstream` (local, PR not opened); vt-421 on both hosts with the retry cap.
- [2026-11-10 `ses_e3b674d77ffe6z70yBg7vCW6nj`](./sessions/2026-11-10-snapshot-index-lock.md) - snapshot git calls wait out another process's `index.lock` (8 jittered retries, about 1.6-3.2 s, logged, lock never removed); the spawner drops the late `EPIPE` of a child that closed stdin unread; `aeaa71c967`, `29e7545775`, merged `3b0f177f0b`; upstreamable `snapshot-lock-upstream` on `github/v1` (`nowaker-github`, PR not opened); vt-419 on both hosts with the retry cap.
- [2026-11-09 `ses_e3d8a6cc6ffegC1MnjWnwibwHN`](./sessions/2026-11-09-home-directory-click.md) - `api.click.onDirectory`: a click on the home footer's directory is offered to plugins (copied when none takes it); Vibeterm's route plugin opens its project chooser from it and moves the unsent prompt; `56d05e171b`, merged `b8933da0d6`; vt-413 on both hosts with the retry cap.
- [2026-11-09 `ses_e3d3aa52effeG1KLcRHIKZ6FDU`](./sessions/2026-11-09-doom-loop-provider-executed.md) - three identical provider-executed `tool_search` calls raised a `doom_loop` ask on m4max; the guard now skips provider-executed calls; `beb7eba846`, merged `5a845affb9`; upstreamable `a9e993aeee` on `github/v1` (`doom-loop-upstream` on `nowaker-github`, PR not opened); vt-410 on both hosts with the retry cap.
- [2026-11-07 `ses_e940a3306ffeuueD3PBtPLwowX`](./sessions/2026-11-07-tool-deferral-hook.md) - `tool.deferral` plugin hook: per tool of every request, `defer_loading` for @ai-sdk/anthropic and @ai-sdk/openai, plus the Responses `tool_search` for OpenAI; opencode-tools `toolDeferral.*` drives it; `ac36448956`, merged `f8f7cf2e33`; vt-407 on desktop.
- [2026-11-05 `ses_e51bbad20ffeGYfUME3WmE9Lnz`](./sessions/2026-11-05-honest-plugin-server-url.md) - `PluginInput.serverUrl` is undefined without an HTTP listener instead of a fabricated `localhost:4096` (m4max lost OMO parent wake to an orphaned serve on 4096); consumer audit: OMO safe, opencode-tools stuck-detector dereferences it but is not loaded; upstreamable `c333ffb3cc` on `github/v1` (no PR), merged as `628e9bb9ee`; vt-404 on both hosts with the retry cap.

- [2026-11-05 `ses_e552a0970ffenpqGnyRp4OwJE1`](./sessions/2026-11-05-async-snapshot-reliability.md) - read-only 3-day check of async snapshots on desktop and m4max: reliable, zero background-snapshot crashes or revert errors; hashless steps follow cross-process `index.lock` collisions under host overload; m4max copies of synced user messages lack `summary` (sync, not snapshots); no source change.

- [2026-11-02 `ses_e62e4b66dffeHaCeeYFr3mvsZ8`](./sessions/2026-11-02-deliver-past-permission.md) - `api.prompt.deliver` sends while opencode's permission or question prompt replaces the composer (session route `PromptHeld`), leaving the prompt shown and unanswered; server proof that such a prompt is stored at once and read after the answer; `99c057215c`, fork-only; vt-399 on both hosts with the retry cap.

- [2026-11-01 `ses_e6489be9fffe4C9rbuuFTkKk1E`](./sessions/2026-11-01-symlink-external-directory.md) - in-project symlinks (file, linked directory, other repo, dangling) that resolve outside now prompt `external_directory` in read/write/edit/apply_patch/glob/grep/lsp; a dangling-link read names its target; upstreamable `b6bdc91b38` on `github/v1` (local, disclosure route pending), merged as `1511b34f5a`; v2 is lexical by design (#38180); vt-397 on both hosts with the retry cap.

- [2026-11-01 `ses_e652b2871ffe8ePJ17VkrGTnma`](./sessions/2026-11-01-apply-revert.md) - prompt-free Apply revert endpoint and native card/palette action, retained draft and disabled-Enter fix; source `c813788a7f`/`9936a766c7`; clean native builds and installed HTTP probes on desktop and m4max, vt-394.

- [2026-11-01 `ses_e6649eb52ffeWA5U81qVUQP5Td`](./sessions/2026-11-01-async-snapshots.md) - per-step snapshots run in the background; only tools that may write wait for them (read-only list in `ToolRegistry`), parts get their hashes when ready, the loop settles before going idle; upstreamable `5890ad1411` on `github/v1` (branch `async-snapshots` on `nowaker-github`, PR not opened), merged as `6977deacde`; vt-391 on both hosts.

- [2026-11-01 `ses_e6683c468ffewy5J1dk7eU3NGi`](./sessions/2026-11-01-upstream-1.19.5.md) - merge upstream `v1` through `v1.19.5` (`006d837c50`) without a force-push, as `6b5b4898ef`; five conflicts (installation, `/update`, worker RPC, sidebar share URL), retry-header cap reapplied; Bun 1.4.4; vt-386 on both hosts.

- [2026-11-01 `ses_e66b728b8ffeIxgqjkEHgEQEui`](./sessions/2026-11-01-background-fork.md) - `/fork-in-background-from-this-message`, `-from-last-message`, `-from-last-prompt` fork without switching, during a running turn: additive fork `id`/`unsettled`, settled in-flight tools, reader-only notice, persisted prompt draft; v2 seams in the feature record; landed as `892325cec5`; vt-384 on both hosts.

- [2026-10-27 `ses_e8079207bfferzKUfQEvpgORlL`](./sessions/2026-10-27-snapshot-housekeeping.md) - snapshot gc repairs empty objects and missing alternates, deletes its own partial packs, runs at most hourly per store with backoff; `snapshot op` timing lines and `snapshot oversized` warnings (`snapshot_oversize_bytes`); landed as `593d18abc2`, `72f013ccac`; vt-376 on both hosts; issue #59766, PR blocked.

- [2026-10-22 `ses_eaca3043cffex00KfTm0HE9UJr`](./sessions/2026-10-22-vibeterm-section.md) - a delivered prompt's `[vibeterm_metadata]` blocks become a Vibeterm section above it, with their own hover, click-to-expand and right-click copy, under tui.json `vibeterm_color`; landed as `6df5f316a7`; vt-373 on both hosts.
- [2026-10-20 `ses_ea36bec92ffeijTeQtWfT4KIU4`](./sessions/2026-10-20-click-commit-kind.md) - a clicked run of 7-40 lowercase hex reaches `api.click.on` as kind `commit`, never copied by opencode; Vibeterm asks git and opens tig, the forge page or a copy; landed as `9f2a993d24`.
- 2026-10-20 `ses_eaba85458ffeY2n7wGqgOYt27p` - isolate pending PKCE
  verifiers (`1cdfe76abb`) and add explicit state-bound external MCP callbacks
  (`843f8b658e`); coordinated with Portal and Vibeterm. See
  [the feature and verification record](#portal-owned-mcp-oauth-callbacks).

- [2026-10-19 `ses_eaca3043cffex00KfTm0HE9UJr`](./sessions/2026-10-19-delivery-provenance-view.md) - user messages show an expandable full delivery provenance from `metadata.vibeterm`; composer `deliver()` carries text-part `metadata` behind `deliveryMetadata: true`; landed as `ad24b3b1e2`.
- [2026-10-18 `ses_eaca65b1bffeZBbc3UZRmHnrMn`](./sessions/2026-10-18-busy-indicator.md) - `busy_indicator` (`scanner` | `spinner`) chooses the running-turn animation in the prompt and `opencode run` footers; fork-only; vt-364 on both hosts; opencode-tools `d4b5a6beb13` enforces Vibeterm default `spinner`.
- [2026-10-18 `ses_eac9cdf26ffeEPtXV2TXi0WMOu`](./sessions/2026-10-18-fork-hook-seams.md) - `experimental.session.compacting` gains the prior summary, both models and retained messages with an overridable `previousSummary`; `shell.env` gains an optional `source`; landed as `e160264623`.

- [2026-10-18 `ses_ed7634c31ffeH84yR0S99Ty8Nd`](./sessions/2026-10-18-paste-dialog-oneline.md) - Paste dialog options remove indents and join into one line; v1 PR #56268 updated; vt-360 on both hosts.

- [2026-10-18 `ses_eae7b2716ffeejeajH2nwHZP45`](./sessions/2026-10-18-test-scratch-lifetime.md) - Supervise OpenCode/TUI test scratch through child failure and interruption, verify both hosts, and attribute Bun package-cache exchange leftovers to their separate owner.

- [2026-10-18 `ses_eae68f338ffepUkW4TfyEKqFCp`](./sessions/2026-10-18-compaction-log-path.md) - Keep always-on compaction diagnostics under the canonical XDG/runtime log directory; real prompt-loop regression and isolated installed HTTP compaction proof.

- [2026-10-17 `ses_eebf9a83fffeIQQwW9gVFo5jaO`](./sessions/2026-10-17-spawn-prompt-recheck.md)
  - The 2026-10-13 "4.3 KB `--prompt` hangs a new-session spawn" report does
    not reproduce on `vt-343`, bare or through `vt-spawn-session`; on `vt-275`
    a one-line prompt hangs the same way, so it was the Bun worker-request
    loss fixed in `vt-285`, not the text. No source change.

- [2026-10-16 `ses_eb83d5fd6ffe2F4YAv9F3pW2IU`](./sessions/2026-10-16-abort-requester.md)
  - `POST /session/{id}/abort?requester=` (`tui`, `tui-revert`, `api`;
    default `api`, others `400`); the TUI sends `tui` for its interrupt and
    `tui-revert` for undo; vt-343 on both hosts; fork-only.

- [2026-10-16 `ses_eb8582f68ffeUwFYhDGSv6jx7B`](./sessions/2026-10-16-fresh-db-concurrent-init.md)
  - Fix concurrent first opens of a fresh database (WAL switch before the
    busy timeout, WAL upgrade deadlock-avoidance BUSY, double schema
    creation); isolated builds on desktop and m4max, nothing installed.

- [2026-10-16 `ses_ed24b7cfbffe5YyKo7piBEsLF6`](./sessions/2026-10-16-tui-prompt-deliver.md)
  - Add `api.prompt.deliver`, so vibeterm deliveries reach a session while a
    dialog is open over its composer, without closing it or touching the
    draft; build and install on both hosts.

- [2026-10-16 `ses_eb93ce62fffekug2rIeYIQFnpF`](./sessions/2026-10-16-transcript-filter.md)
  - `/filter` (ctrl+x f) dialog shows or hides 13 entry kinds, with tool calls
    and file actions narrowed by name; `transcript.show` defaults; vt-327 on
    both hosts; no v1 PR (needs #56007, #53871, #53660).

- [2026-10-16 `ses_eec5b71ddffe4A47jCysfkQh6l`](./sessions/2026-10-16-history-bar.md)
  - Benchmark load all on ten long sessions (+1.3-4.3 GB, 15-164 s); three-row
    hidden-messages bar with 100-message pages and a `load all (slow / memory
heavy)` label from measured per-message cost; vt-326 on both hosts; v1
    issue #56279 and PR #56280.

- [2026-10-16 `ses_ed7634c31ffeH84yR0S99Ty8Nd`](./sessions/2026-10-16-paste-dialog-mode.md)
  - `prompt.paste_mode: "dialog"` opens a paste dialog with remembered
    options and a live editable preview; v1 PR #56268 on #54463; vt-322 on
    both hosts; enforced through Vibeterm (opencode-tools `33022c63`).

- [2026-10-16 `ses_eb98d3216ffe2113Brjvcvlgcr`](./sessions/2026-10-16-input-line-discard.md)
  - `input.line_discard` (`bash` | `zsh`) decides ctrl+u in every text field;
    issue #56242, v1 PR #56246; vt-321 on both hosts; opencode-tools
    `5f9ef2bf` makes Vibeterm's fields follow the same value.

- [2026-10-15 `ses_ebbf8304effeyn1vwapV0HP1Bm`](./sessions/2026-10-15-file-tool-limit.md)
  - read, write, edit, grep and glob end after 10 minutes (a lower
    `tool_timeout.default` applies); ripgrep aborted with the call; added to
    PR #54503; installed `vt-310` on both hosts, FIFO-read proof.

- [2026-10-15 `ses_ed1e2b932ffe6tTqhsOiGuYXRE`](./sessions/2026-10-15-file-output-syntax.md)
  - Tool history screened (bash reads/searches, read, grep, grep_app, context7);
    `syntax.file_output` colors file contents in tool output by language; v1 PR
    #56007 on #54968; installed `vt-308` on both hosts.

- [2026-10-15 `ses_ebdb29581ffeD6A9dXs1sZAis2`](./sessions/2026-10-15-config-walk-root.md)
  - Backport of v2: `opencode.json`/`.opencode/` found up to the filesystem
    root, past the git root, nearest wins, global guards; no upstream PR;
    vt-305 on both hosts, `debug config` proof.

- [2026-10-15 `ses_ebdf069dbffeooZAqUSORaYd5z`](./sessions/2026-10-15-prompt-history-scope.md)
  - `prompt.history_scope` (`global` | `session`) scopes up / down to the
    session's own prompts; v1 PR #55902; vt-304 on both hosts;
    opencode-tools `7bc57a3d` enforces Vibeterm's tui.json defaults while
    unset, `session` among them.

- [2026-10-14 `ses_ee6a1ab65ffeoR9UKM5RnpfCzC`](./sessions/2026-10-14-click-any-id.md)
  - A click on any other ID in the transcript (`prt_`, a plugin's `sch_`, a
    `callID:` value) is handed to `api.click.on` as kind `id` with the text
    before it, else copied; build and install on both hosts.

- [2026-10-14 `ses_ed1e2b932ffe6tTqhsOiGuYXRE`](./sessions/2026-10-14-shell-command-collapse.md)
  - `tool_input.collapse` cuts long bash commands, `tool_output.tail` shows
    output's last lines with v2's `collapseTail`, and `tool_output.head` keeps
    first lines above a `(N more lines)` marker; v1 PR #55421, v2 PR #55444;
    opencode-tools `a42e4c6` stops a new TUI knob dropping the shared layer.
  - `browser` calls: plugin input capped per tool, JSON output drawn as YAML
    rows (`json-as-yaml`, `tool_output.collapse_yaml`); opencode-tools
    `bb40e38`/`591ade8` make per-tool tui.json values Vibeterm knobs.

- [2026-10-14 `ses_ec57be11affe3kxXJ4WyM3OwOY`](./sessions/2026-10-14-user-message-markdown.md)
  - `syntax.user_messages` colors markdown in submitted messages; `syntax.blocks`
    and `api.blocks.register` draw delimited blocks, `[vibeterm_*]` as YAML via
    the route plugin; issues #55439/#55440, PRs #55441/#55442; vt-292 on both
    hosts, enforced on both.

- [2026-10-14 `ses_eebf9a83fffeIQQwW9gVFo5jaO`](./sessions/2026-10-14-instant-drag-copy.md)
  - A drag anywhere on opencode's instant home and "Loading session…" screens
    copies the drawn text (OSC 52 plus native clipboard), not only inside the
    prompt; PTY drags in both startup phases; build and install on both hosts.

- [2026-10-14 `ses_ec549ca11ffeaEknagLhxmfpFp`](./sessions/native-fork-lineage.md) - Exact native-fork source lineage in the initial creation event; isolated native runtime and installed desktop/m4max HTTP proof, with both migration guard gates passing.

- [2026-10-14 `ses_ec6f8faa7ffeQU4hWGG3qv7cSp`](./sessions/2026-10-14-prompt-admission.md)
  - `prompt_async` acknowledges durable admission, returns a marked
    `PromptAdmissionError` for confirmed rejection, and stops rejected
    concurrent duplicates; real HTTP regressions and desktop installed proof.

- [2026-10-13 `ses_eebf9a83fffeIQQwW9gVFo5jaO`](./sessions/2026-10-13-tui-spawn-hang.md)
  - A spawned new-session tab stayed blank because Bun 1.4.x drops worker
    messages sent during the worker's top-level awaits; red/green on the
    installed binaries for `95113b27bc`'s `rpc.ready` handshake, pushed with
    m4max's forklog to both remotes; no upstream PR (upstream builds with Bun
    1.3.14).

- [2026-10-12 `ses_ecd4cb9a4ffexYnAMRzHjPZDUp`](./sessions/2026-10-12-tui-config-precedence.md)
  - Audit every fork tui.json key against kv.json toggles: a set key now
    decides over a remembered toggle (sidebar context, pin title, session ID,
    keep scroll, turn timing, sidebar order), `tool_output.collapse` shows
    generic output, toggles toast; carried onto nine owning branches;
    opencode-tools `KV_TOGGLES`; build and install on both hosts.

- [2026-10-12 `ses_ece4671adffe4Y4d8Yv35NSjXh`](./sessions/2026-10-12-v1-v2-patch-rig.md)
  - opencode-tools `opencode-patch-rig.ts` tests every TUI patch on v1 and v2
    in a real terminal; the [matrix](#tui-patches-on-v1-and-v2); nine v2
    ports with PRs #54958-#54966 and #54978 against `dev`.

- [2026-10-12 `ses_ece469f46ffeIkbDfxO1jJY6D6`](./sessions/2026-10-12-home-screen-layout.md)
  - The prompt never grows past the screen; `prompt.min_height`, percentage
    sizes, `home.logo`/`tips`/`prompt_position`, logo gap one row; upstream
    issues #54946/#54947, PRs #54948/#54949; opencode-tools seeds Vibeterm's
    defaults; build and install on both hosts.

- [2026-10-12 `ses_eebf9a83fffeIQQwW9gVFo5jaO`](./sessions/2026-10-12-tui-worker-hang.md)
  - `opencode -s` hung forever when a busy database failed session
    maintenance at startup: maintenance now retries the lock for up to 60 s,
    and a failed TUI worker request is answered (issue #54934, PR #54936
    against `v1`); build and install on both hosts.

- [2026-10-12 `ses_ed1e2b932ffe6tTqhsOiGuYXRE`](./sessions/2026-10-12-tool-input-compact.md)
  - Tool input block: one row per value while collapsed, compact YAML lists;
    PR #54707 amended; opencode `*.scm` typecheck fix; tool output colored
    by `syntax.tool_output` (PR #54968); build and install on both hosts.

- [2026-10-11 `ses_ed1e2b932ffe6tTqhsOiGuYXRE`](./sessions/2026-10-11-tool-syntax-coloring.md)
  - Syntax coloring in tool calls: bash command, heredocs by consumer, file
    languages with bundled grammars, opt-in tool input block; upstream PRs
    #54704-#54707; build and install on both hosts.

- [2026-10-11 `ses_ee68aab01ffei41gwUGJ5ESj6W`](./sessions/2026-10-11-tui-footer-midnight.md)
  - On-screen footers and timestamps switch to the date-and-time form at
    local midnight from one shared timer; PR #53877 branch and body
    updated; build and install on both hosts.

- [2026-10-11 `ses_ed2434bbbffelX96qcp5XqFLNw`](./sessions/2026-10-11-fork-test-regressions.md)
  - Fix three fork-owned test regressions: unpaged session messages skip
    the response schema, metadata updates lost to the provenance merge,
    OpenAI OAuth dropped for the default baseURL; PR #53660 head amended;
    build and install on both hosts.

- [2026-10-11 `ses_ed759a0b4ffeCubC9xxc8hYgHY`](./sessions/2026-10-11-revert-keep-missing.md)
  - A file revert deleted every file whose earlier content the snapshot store
    had pruned; it now keeps them and names them in a notice. Issue #54577,
    PR #54578 against `v1`; build and install on both hosts.

- [2026-10-11 `ses_ee0ceb1aaffeh6u0RxoARcBsk1`](./sessions/2026-10-11-owner-retirement.md)
  - Idle-safe engine and native composer retirement for Vibeterm's durable,
    fenced whole-server restart scheduler; source and real-surface verification.

- [2026-10-11 `ses_ed5bde150ffepnn3xqxHaucDLN`](./sessions/2026-10-11-tool-call-time-limit.md)
  - A hard time limit on every tool call (`tool_timeout`, plugin
    `tool({ timeout })`, MCP `tool_timeout`), upstream PR #54503; build and
    install on both hosts, desktop serve units restarted.
- [2026-10-11 `ses_ed5f9f826ffeno6fI51rL96d5Q`](./sessions/2026-10-11-upstream-v1-19.md)
  - Upstream `dev` became the v2 line: repoint the fork, `build.sh` and
    opencode-tools from `github/dev` to `github/v1`, rebase `dev-nowaker`
    onto `v1.19.0`, retarget the open and closed upstream PRs to `v1`;
    build and install on both hosts.
- [2026-10-10 `ses_ed759a0b4ffeCubC9xxc8hYgHY`](./sessions/2026-10-10-revert-unqueue.md)
  - "Revert messages" vs "Revert messages and files" (`files` on the revert
    route, `revert.files`, fork default messages only), reverts shown at once,
    and "Unqueue" for a queued prompt with a race-safe server guard; PRs
    #54436 and #54437; build and install on both hosts.
- [2026-10-10 `ses_ef46f1775ffe29MtElYF4DQySL`](./sessions/2026-10-10-home-end-regression.md)
  - Fix the editor-standard Home/End regression seen from m4max: repeated
    home/end stay on the line (`gotoLineEdge`), and the Terminal.app VibeTerm
    profile sends ctrl and ctrl+option Home/End (dotfiles `f201350`); build
    and install on both hosts.

- [2026-10-09 `ses_ef46f1775ffe29MtElYF4DQySL`](./sessions/2026-10-09-editor-home-end.md)
  - Default Home/End to the editor-standard scheme (`home`/`end` line,
    `ctrl+home`/`ctrl+end` prompt, `ctrl+alt+home`/`ctrl+alt+end`
    conversation), fork-only; opencode-tools composer fallback `ctrl+end`;
    build and install on both hosts.

- [2026-10-08 `ses_ee26f677effe6fzY9wzepyBf13`](./sessions/2026-10-08-shell-env-message-id.md)
  - `messageID` in the `shell.env` hook input; upstream PR #54032; build
    and install on both hosts.

- [2026-10-08 `ses_ee2d6b316ffeQ4Lr6J5QvW225u`](./sessions/2026-10-08-v1-db-guard-gate.md)
  - `.vibeterm/build.sh` refuses to install a binary the v1 database guard
    gate has not passed.

- [2026-10-08 `ses_ee68aab01ffei41gwUGJ5ESj6W`](./sessions/2026-10-08-tui-footer-datetime-format.md)
  - `datetime_format` for every time the TUI writes, each message ID once,
    the footer on a block tool's expand hint line, a stopwatch on running
    tool calls, a blank line before a prompt's footer, and
    `tool_output.collapse` (PR #54039); PR #53877 branch and
    body updated; build and install on both hosts, `YYYY-MM-DD` /
    `HH:mm:ss` in their `tui.json`.

- [2026-10-07 `ses_ee68aab01ffei41gwUGJ5ESj6W`](./sessions/2026-10-07-tui-footer-elements.md)
  - One `footer` setting with the same value (all, none, important, type
    list) for agent, model, variant, time, duration, total and the new
    message ID, on every tool call too; PR #53877 (bot-closed, v1); build
    and install on both hosts, every key `"all"` in their `tui.json`.

- [2026-10-07 `ses_ee68a7aceffeiGmNH03eS7PU61`](./sessions/2026-10-07-tui-click-controls.md)
  - Click the prompt's agent, model, variant and hints, the sidebar title and
    an MCP row to run their command or toggle the server, also queued from
    the instant startup screens; then ID clicks (copy, or a plugin through
    `api.click.on`), esc interrupt, usage, directory, footer model, Modified
    Files and todo clicks; PR #53871 (bot-closed, v1); build and install on
    both hosts.

- [2026-10-07 `ses_ee69f1639ffeFBENk91r80bAJB`](./sessions/2026-10-07-compaction-queued-resume.md)
  - A `/compact` during a running turn no longer swallows a prompt queued
    around it and no longer ends the turn: the prompt is answered after the
    summary, or the turn continues; proved live in a TUI tab; upstream issue
    #53862 and PR #53863; build and install on both hosts.

- [2026-10-07 `ses_eec44cf7effeFCqQefM0NkWLaW`](./sessions/2026-10-07-tui-footer-variant.md)
  - Add `footer_variant` so assistant message footers show the turn's
    variant (`high`, `max`); upstream issue #53846 and PR #53848, needs a v2
    port later; build and install on both hosts, `true` set in their
    `tui.json`.

- [2026-10-07 `ses_ee74c94dfffe71uYsYScadAio7`](./sessions/2026-10-07-tui-prompt-admission.md)
  - Keep a failed prompt's draft until the server stores it, restore it (above
    any newer text, caret kept), reconcile an ambiguous send by its client
    message ID before resending, and never let the server run a known message
    ID twice; build and install on both hosts.

- [2026-10-07 `ses_eebf2e45cfferJAfg1d5eBsDB6`](./sessions/fork-audit.md#prompt-failure-follow-up-2026-10-07)
  - Record transaction phase and bounded SQLite identifiers at the existing
    HTTP failure log, without changing recovery or the original error.

- [2026-10-06 `ses_eebf9a83fffeIQQwW9gVFo5jaO`](./sessions/2026-10-06-tui-instant-prompt.md)
  - Paint an editable home prompt within ~50 ms of `opencode` and capture
    early input (`startup.instant_prompt`, `startup.early_input`), then the
    session screen for `-s`/`-c`, and keep a damaged startup cache or a small
    pane from breaking startup; upstream issue #53696 and PR #53698; build and
    install on both hosts.

- [2026-10-06 `ses_eec5b2a34ffe9sjf6Wf21vNSMg`](./sessions/2026-10-06-idle-cpu-startup.md)
  - Idle CPU, memory and time to prompt: a hermetic harness, a file logger
    that no longer wakes every second (-15% idle CPU; issue #53673, PR
    #53674), and the provider catalog off the blocking bootstrap (-250 ms to
    prompt; issue #53679, PR #53680); build and install on both hosts.

- [2026-10-06 `ses_eec44ad14ffeownfvFKtEeqk4N`](./sessions/2026-10-06-tui-composer-caret.md)
  - Let TUI plugins read and place the composer caret, so vibeterm's restored
    drafts keep it; build and install on both hosts.

- [2026-10-06 `ses_eebf95604ffekfFQU7LOgARLnt`](./sessions/2026-10-06-sidebar-session-id.md)
  - Add `sidebar.session_id` and `/session-id` to show the session ID below
    the sidebar title; upstream issue #53662 and PR #53663; installed on both
    hosts, no host `tui.json` change.

- [2026-10-06 `ses_eec5b71ddffe4A47jCysfkQh6l`](./sessions/2026-10-06-tui-history-crop.md)
  - Add `transcript.max_messages` and `transcript.keep_first_prompt`, a
    hidden-messages divider with load above/below/all, and `after`/`order`/
    `X-Total-Count` on the paged messages route; RSS/CPU at 50/100/200;
    issue #53642, PR #53660; build and install on both hosts.

- [2026-10-06 `ses_eec446a24ffebz6buEl7LB2m3O`](./sessions/2026-10-06-tui-session-abort.md)
  - Add `session_abort` (`/abort`, single press, default `alt+escape`, ESC
    bursts resolve to it) and show `aborting…` as soon as any abort is
    requested; issues #53652/#53653, PRs #53655/#53656; build and install on
    both hosts, `alt+escape,ctrl+k` set in their `tui.json`.

- [2026-10-06 `ses_eec3e5569ffe2otGPxp4LBssZb`](./sessions/2026-10-06-tui-part-timestamps.md)
  - Add `timestamps` (`all`, `none`, a list of `user`, `assistant`, `text`,
    `reasoning`, `tool`, `error`, `compaction`) so tool calls and other
    entries show when they finished; PR #53654 on #42498; build and install
    on both hosts, `all` set in their `tui.json`.

- [2026-10-06 `ses_eec44cf7effeFCqQefM0NkWLaW`](./sessions/2026-10-06-tui-model-label.md)
  - Add `model_label` (`name`/`id`) so message footers and the prompt show
    `providerID/modelID`; upstream issue #53638 and PR #53639; build and
    install on both hosts, `id` set in their `tui.json`.

- [2026-10-06 `ses_ef46f1775ffe29MtElYF4DQySL`](./sessions/2026-10-06-tui-nav-layout.md)
  - Move prompt navigation to `ctrl+up`/`ctrl+down` and blocks to
    `ctrl+alt+shift+up`/`down` (PR #53333 amended); `ctrl+end` remembers a
    scrolled-up position for the next `ctrl+home` (issue #53629, stacked PR
    #53630); build and install on both hosts.

- [Fork inventory and regression audit `ses_eeda1d251ffel81U5Y42j4kb33`](./sessions/fork-audit.md)
  - Establish reciprocal inventory ownership and behavioral regression gates.

- [2026-10-05 `ses_ef81ad30fffeo7m3HoZisuJdli`](./sessions/2026-10-05-sidebar-header-select.md)
  - Make the values on sidebar header lines (compact Context, MCP counts,
    Todo summary, "are disabled") drag-copyable again beside the section
    drag handle; PR #53217 head amended; build and install on both hosts.

- [2026-10-05 `ses_ef46f1775ffe29MtElYF4DQySL`](./sessions/2026-10-05-tui-block-nav.md)
  - Add block (`ctrl+up`/`ctrl+down`) and landmark (`ctrl+shift+up`/
    `ctrl+shift+down`) transcript navigation and `ctrl+home`/`ctrl+end`;
    upstream issue #53331 and PR #53333; build and install on both hosts.

- [2026-10-05 `ses_ef49a49d9ffeKmNRrjg4DFrQtW`](./sessions/2026-10-05-sidebar-todo-completed.md)
  - Add `sidebar.todo_completed` (`hide`, `collapsed`, `show`) so an
    all-completed todo list stays in the sidebar; build and install on both
    hosts, `show` set in their `tui.json`.

- [2026-10-04 `ses_ef48e41cfffeCewCXcQUj6z1n2`](./sessions/2026-10-04-sidebar-mcp-list.md)
  - Add `sidebar.mcp_list` (`descriptive`/`compact`) so the sidebar MCP rows
    can drop their status text; upstream issue #53321 and PR #53322; build
    and install on both hosts, `compact` set in their `tui.json`.

- [2026-10-04 `ses_ef6439100ffea6UZ1MqYyvXDjR`](./sessions/2026-10-04-sidebar-context-colors.md)
  - Add `usage.context_color`, `usage.context_thresholds` and
    `usage.cost_thresholds` to color context usage and cost in the sidebar
    Context block and the prompt footer; upstream issue #53263 and PR
    #53264; build and install on both hosts, `colored` set in their
    `tui.json`.

- [2026-10-04 `ses_ef6415913ffeq4hyR0MCqsjDsn`](./sessions/2026-10-04-sidebar-todo-summary.md)
  - Show todo counts after the sidebar Todo heading (`sidebar.todo_summary`,
    `sidebar.todo_summary_style`); upstream issue #53258 and PR #53259;
    build and install on both hosts, `always` set in their `tui.json`.

- [2026-10-04 `ses_ef63ef95cffeIfyDzjCjdXqrYc`](./sessions/2026-10-04-sidebar-mcp-summary.md)
  - Add `sidebar.mcp_summary` for per-status colored counts on the sidebar
    MCP heading; upstream issue #53260 and PR #53261; build and install on
    both hosts, `always` set in their `tui.json`.

- [2026-10-04 `ses_ef81ad30fffeo7m3HoZisuJdli`](./sessions/2026-10-04-sidebar-section-order.md)
  - Order and hide sidebar sections from `tui.json` (`sidebar.order`,
    `sidebar.hidden`) and reorder them by dragging headers; upstream issue
    #53198, PRs #53201 and #53217; build and install on both hosts.

- [2026-10-04 `ses_ef81ca107ffet5DwnFLaGWlUap`](./sessions/2026-10-04-scroll-anchor.md)
  - Stop new AI output from sliding a scrolled-up transcript in sessions past
    100 messages; upstream PR #53219 closing #41243; build and install on
    desktop and m4max.

- [2026-10-04 `ses_f01c05e81ffeH39PdmzetO2pyw`](./sessions/2026-10-04-llm-test-models-read.md)
  - Fix `llm.test.ts`'s mock queue, which `openai`'s served-model read
    consumed after the `v1.18.34` rebase; no build.

- [2026-10-04 `ses_ef81b7a80ffeaAyKTHFHlHGXVs`](./sessions/2026-10-04-sidebar-context-compact.md)
  - Add an expanded/compact sidebar Context display with a header toggle;
    upstream issue #53200 and PR #53205; build and install on both hosts,
    `compact` set in their `tui.json`.

- [2026-10-04 `ses_ef81bccccffeaNpV0Vw2TPKgyP`](./sessions/2026-10-04-sidebar-pin-title.md)
  - Add `sidebar.pin_title` and `/pin-title` so a scrolling sidebar keeps the
    session title on top with the scrollbar below it; upstream issue #53193
    and PR #53194; build and install on both hosts, enabled in their
    `tui.json`.

- [2026-10-04 `ses_ef81c7229ffeqHzmyR9O4v0AMH`](./sessions/2026-10-04-keep-scroll-on-submit.md)
  - Add `keep_scroll_on_submit` and `/keep-scroll` so a submitted prompt does
    not yank a scrolled-up view down; upstream issue #53186 and PR #53187;
    build and install on both hosts, enabled in their `tui.json`.

- [2026-10-04 `ses_ef81db9cdffe5vRz7Y2HqCmvNs`](./sessions/2026-10-04-upstream-1.18.34.md)
  - Rebase `dev-nowaker` onto upstream `dev` past `v1.18.34` without
    conflicts, reapply the retry-header cap, build and install on both hosts;
    bisect a pre-existing `llm.test.ts` regression to `eb573a78de`.

- [2026-10-04 `ses_ef81b0c61ffe9TD8cftI93JGis`](./sessions/2026-10-04-sidebar-lsp-disabled-oneline.md)
  - Fold the sidebar's "LSPs are disabled" into the LSP heading line;
    upstream issue #53183 and PR #53185.

- [2026-10-04 `ses_ef81c1485ffeC5Sb59U9mVI77g`](./sessions/2026-10-04-tui-turn-timing.md)
  - Show completion time and duration on every assistant turn and the total
    on the final one (`turn_timing`, `/turn-times`, `/turn-durations`);
    upstream issue #53192 and PR #53195; build and install on desktop and
    m4max.

- [2026-10-03 `ses_efb698c02ffefXlxsxKlISKpRH`](./sessions/2026-10-03-log-reopen.md)
  - Reopen `opencode.log` when a rotator renames or deletes it, so
    rename-based rotation is lossless; build and install on desktop and
    m4max; upstream issue #53089 and PR #53090.

- [2026-10-02 `ses_f011ccc18ffeZAKpRC9OjZ40a8`](./sessions/2026-10-02-agent-name-lookup.md)
  - Resolve a renamed agent (`agent.plan.name = "OC-Plan"`) by its name so
    `opencode run --agent plan` works; explain the lost error-ref log line
    (upstream exit-before-flush); build and install on desktop and m4max.

- [2026-10-02 `ses_f01c05e81ffeH39PdmzetO2pyw`](./sessions/2026-10-02-openai-gateway-parity.md)
  - Give `openai/` behind a gateway baseURL `openai-meridian`'s served models
    and small model, let a configured baseURL beat Codex OAuth, stamp fork
    builds as an unmanaged install, build and install on desktop and m4max.

- [2026-09-30 `ses_f0f108c6dffeMymgpAsLy9LESM`](./sessions/2026-09-30-upstream-1.18.33.md)
  - Rebase `dev-nowaker` onto upstream `dev` past `v1.18.33`, reapply the
    retry-header cap, build and install on both hosts.

- [2026-09-29 `ses_f0fa472b3ffewPFKUIOfLnesvB`](./sessions/2026-09-29-vt-version-stamp.md)
  - Track the build script in the fork, stamp builds `<base>-vt-<seq>-<sha>`,
    keep registry and semver consumers on the base release, build and install.

- [2026-09-29 `ses_f106b7eecffenW3xCMfi1WsXia`](./sessions/2026-09-29-openai-meridian-served-models.md)
  - Make `openai-meridian` offer exactly what meridian-gpt serves, drop the
    config whitelist, build and install.

- [2026-09-28 `ses_f14dc2d9effeJ663ftS9g8dVoS`](./sessions/2026-09-28-openai-meridian-small-model.md)
  - Give `openai-meridian` a small model its Codex backend serves, fold the
    three provider clones into one table, build and install.

- [2026-09-27 `ses_f19bcd194ffecw7EE6UaCiWdxI`](./sessions/2026-09-27-tui-composer-read.md)
  - Let TUI plugins read the composer and restore its parts, for vibeterm's
    native draft persistence; build and install without restarting services.

- [2026-09-27 `ses_f1b584ed7ffe6o2WMYwwpxohpL`](./sessions/2026-09-27-openai-meridian-provider.md)
  - Land the `openai-meridian` provider clone, build, install, and configure it
    for the Meridian ChatGPT gateway without restarting existing processes.

- [2026-09-26 `ses_f1f9b9b74ffe8xPPTsmvM4op8M`](./sessions/2026-09-26-summary-event-dedup.md)
  - Integrate the emitter-only guard and verify the installed desktop binary
    without pruning, a version bump, or restarting existing processes.

- [Session maintenance protocol-3 distribution](./sessions/session-maintenance.md)

- [2026-08-29 `ses_166c2c2b5ffe5Fr8aJwwuDgWT3`](./sessions/2026-08-29-upstream-bump-and-forklog.md)
  - Integrate `v1.18.25`, verify every seam, rebuild, and establish linked
    feature/session provenance.
- [2026-09-02 `ses_166c2c2b5ffe5Fr8aJwwuDgWT3`](./sessions/2026-09-02-opencode-omo-refresh.md)
  - Reconcile Linux and macOS feature work, integrate `v1.18.27`, rebuild both
    hosts, and refresh OMO assignments.
- [2026-09-04 `ses_fb9a784deffe7zkW0r8oo25Nkg`](./sessions/2026-09-04-opencode-omo-refresh.md)
  - Integrate `v1.18.29`, rebuild the macOS fork, and migrate OMO overrides to
    canonical reasoning without changing effective assignments.
- [2026-09-08 `ses_fb9a784deffe7zkW0r8oo25Nkg`](./sessions/2026-09-08-opencode-dev-omo-refresh.md)
  - Integrate upstream `dev` past `v1.18.29` for the Astra prompt, rebuild the
    macOS fork, and report OMO assignments read-only around an OMO reinstall.
- [2026-09-09 `ses_f76ce0cf6ffejNGTCJyk7ooYc5`](./sessions/2026-09-09-watcher-emfile-wedge.md)
  - Stop a refused inotify instance from parking the JS main thread and wedging
    every turn, authored on upstream `a9a6fad0f` and cherry-picked in.
- [2026-09-10 `ses_f76ce0cf6ffejNGTCJyk7ooYc5`](./sessions/2026-09-10-watcher-emfile-acceptance.md)
  - Establish whole-turn acceptance for the inotify preflight on throwaway
    Linux VMs, including Arch's packaged `opencode-bin` reproducing the wedge
    and a compiled patched binary surviving it.
- [2026-09-22 `ses_fb9a784deffe7zkW0r8oo25Nkg`](./sessions/2026-09-22-dev-nowaker-rebuild.md)
  - Replay every customization onto upstream `dev` as the linear `dev-nowaker`,
    retire `master-nowaker`, and stamp builds with the contained release.

Historical session evidence remains in each feature timeline. A historical
session does not get a fabricated file when its full narrative was not found.

## tui.json settings and runtime toggles

Rule for every tui.json key that also has a runtime toggle (palette command,
slash command, click or drag): **set in tui.json, it decides on every start
and the toggle lasts until opencode exits, with a toast saying so; unset, the
toggle is remembered in `kv.json`.** A new key must not duplicate an upstream
kv toggle; give that toggle a tui.json default under this rule instead. Read
such a key as `sessionOverride() ?? config ?? kv.get(key, default)`, never
`kv.get(key, config)`. List it in tui.mdx "Settings with a toggle" and in
opencode-tools `KV_TOGGLES`. Inventory and history:
[feature record](./features/2026-10-12-tui-config-toggle-precedence.md).

## TUI patches on v1 and v2

Upstream `dev` is v2; v1 (`github/v1`) gets maintenance only. Each TUI patch
keeps its v1 PR and branch; a v2 port is a separate `v2-<name>` branch cut
from `github/dev` with its own PR against `dev`. The opencode-tools rig
[`opencode-patch-rig.ts`](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/_lib/opencode-patch-rig/README.md)
produces this table: `bun opencode-patch-rig.ts --all` (about 35 minutes;
`--levels apply` alone takes 40 seconds). `proved` means the scenario passes
with the patch and fails on the vanilla base; `pass` without a scenario means
the stack applies, typechecks and its own tests pass.

v2 cost: `ported` (PR open), `S`/`M`/`L` (estimated port size; M and L wait
for a decision), `not applicable` (v2 has no such surface), `superseded` (v2
already behaves so).

Run 2026-10-12, v1 `dfb56f76c7` (`v1.19.0`), v2 `039eb85ba1`;
[session record](./sessions/2026-10-12-v1-v2-patch-rig.md).

| Patch                      | v1 PR                            | v1                                                                      | v2                                                                                                                                                                                                      | v2 PR                                                      |
| -------------------------- | -------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `tui-lsp-oneline`          | #53185                           | proved                                                                  | not applicable: v2 sidebar has no LSP section                                                                                                                                                           | -                                                          |
| `tui-submit-scroll`        | #53187                           | proved                                                                  | ported `v2-keep-scroll` (`session.keep_scroll_on_submit`), proved                                                                                                                                       | [#54963](https://github.com/anomalyco/opencode/pull/54963) |
| `tui-sidebar-pin-title`    | #53194                           | pass                                                                    | superseded: v2 draws the title above the sidebar scroll box                                                                                                                                             | -                                                          |
| `tui-turn-timing`          | #53195                           | proved                                                                  | M: v2 footer already shows duration; time of day, the total and `/turn-times` need porting                                                                                                              | -                                                          |
| `tui-sidebar-order`        | #53201                           | proved                                                                  | L: v2 rewrote the plugin slot host                                                                                                                                                                      | -                                                          |
| `tui-context-display`      | #53205                           | proved                                                                  | ported `v2-context-compact` (`session.context`), proved                                                                                                                                                 | [#54966](https://github.com/anomalyco/opencode/pull/54966) |
| `tui-sidebar-drag`         | #53217                           | pass                                                                    | L, after sidebar order                                                                                                                                                                                  | -                                                          |
| `fix-scroll-follow`        | #53219                           | pass                                                                    | likely superseded: v2 pins its mounted span when the reader leaves the bottom (`routes/session/index.tsx`); no scenario yet                                                                             | -                                                          |
| `tui-todo-summary`         | #53259                           | pass                                                                    | not applicable: v2 sidebar has no Todo section                                                                                                                                                          | -                                                          |
| `tui-mcp-summary`          | #53261                           | proved                                                                  | ported `v2-mcp-summary` (`session.mcp_summary`), proved                                                                                                                                                 | [#54960](https://github.com/anomalyco/opencode/pull/54960) |
| `tui-context-colors`       | #53264                           | proved                                                                  | ported `v2-context-colors` (`usage`), proved, stacked on #54966                                                                                                                                         | [#54978](https://github.com/anomalyco/opencode/pull/54978) |
| `tui-todo-completed`       | -                                | pass                                                                    | not applicable: no Todo section                                                                                                                                                                         | -                                                          |
| `tui-mcp-list`             | #53322                           | proved                                                                  | ported `v2-mcp-list` (`session.mcp_list`), proved                                                                                                                                                       | [#54965](https://github.com/anomalyco/opencode/pull/54965) |
| `tui-block-nav`            | #53333                           | pass                                                                    | L: v2 has its own message navigation and anchors; compare first                                                                                                                                         | -                                                          |
| `tui-home-return`          | #53630                           | pass                                                                    | L, after block navigation                                                                                                                                                                               | -                                                          |
| `tui-model-id`             | #53639                           | proved                                                                  | ported `v2-model-label` (`session.model_label`), proved                                                                                                                                                 | [#54962](https://github.com/anomalyco/opencode/pull/54962) |
| `tui-part-timestamps`      | #53654                           | proved                                                                  | M, after turn timing                                                                                                                                                                                    | -                                                          |
| `abort-feedback`           | #53655                           | proved                                                                  | ported `v2-abort-feedback`, proved                                                                                                                                                                      | [#54961](https://github.com/anomalyco/opencode/pull/54961) |
| `abort-keybind-feedback`   | #53656                           | proved                                                                  | M: command, keybind and Escape-burst resolver in v2's keymap                                                                                                                                            | -                                                          |
| `tui-history-crop`         | #53660                           | proved                                                                  | L: needs v2 server paging and sync                                                                                                                                                                      | -                                                          |
| `sidebar-session-id`       | #53663                           | proved                                                                  | ported `v2-sidebar-id` (`session.sidebar_id`, no `/session-id`), proved                                                                                                                                 | [#54964](https://github.com/anomalyco/opencode/pull/54964) |
| `tui-lazy-provider-list`   | #53680                           | pass                                                                    | superseded: v2 starts the location catalog load without awaiting it (`context/location.tsx`); only `--prompt` auto-submit waits for it                                                                  | -                                                          |
| `provisional-prompt`       | #53698                           | conflict: PR head predates `v1.19.0` (`dev-nowaker` carries it rebased) | L: v2 plan phase 2                                                                                                                                                                                      | -                                                          |
| `tui-footer-variant`       | #53848                           | proved                                                                  | ported `v2-footer-variant` (`session.variant`), proved                                                                                                                                                  | [#54958](https://github.com/anomalyco/opencode/pull/54958) |
| `tui-click-controls-pr`    | #53871                           | conflict: PR head predates `v1.19.0`                                    | L: 15 files                                                                                                                                                                                             | -                                                          |
| `tui-footer-elements`      | #53877                           | proved                                                                  | L: v2 footer rewritten                                                                                                                                                                                  | -                                                          |
| `tui-tool-collapse`        | #54039                           | proved                                                                  | M: v2 tool views and verbosity differ                                                                                                                                                                   | -                                                          |
| `tui-command-collapse`     | #55421                           | not in the rig yet                                                      | v2 already cuts the command to 2 rows and tails output; `v2-shell-collapse` makes both limits configurable (`session.shell_lines`, `session.shell_command_lines`); `tool_output.head` needs porting (S) | [#55444](https://github.com/anomalyco/opencode/pull/55444) |
| `v1-revert-messages`       | #54436                           | pass                                                                    | L: v2 revert is server-side and different                                                                                                                                                               | -                                                          |
| `v1-unqueue-prompt`        | #54437                           | pass                                                                    | superseded: v2's Queued prompts dialog has "undo" (`queued_prompt.undo`), which cancels the prompt and puts it back in the prompt box                                                                   | -                                                          |
| `paste-placeholder-delete` | #54457                           | proved                                                                  | M: the `@opentui/core` 0.4.5 patch needs redoing for 0.5.17                                                                                                                                             | -                                                          |
| `paste-summary-config`     | #54458                           | proved                                                                  | ported `v2-paste-summary` (`prompt.paste_summary`), proved                                                                                                                                              | [#54959](https://github.com/anomalyco/opencode/pull/54959) |
| `paste-raw-key`            | #54459                           | proved                                                                  | M                                                                                                                                                                                                       | -                                                          |
| `prompt-undo-history`      | #54460                           | pass                                                                    | L                                                                                                                                                                                                       | -                                                          |
| `paste-edit-dialog`        | #54463                           | pass                                                                    | L                                                                                                                                                                                                       | -                                                          |
| `paste-dialog-mode`        | #56268                           | not in the rig yet                                                      | L, after `paste-edit-dialog`                                                                                                                                                                            | -                                                          |
| `transcript-filter`        | - (needs #56007, #53871, #53660) | not in the rig yet                                                      | L: v2 transcript rewritten                                                                                                                                                                              | -                                                          |
| `bash-syntax`              | #54704                           | proved                                                                  | M: v2 tool views rewritten                                                                                                                                                                              | -                                                          |
| `heredoc-syntax`           | #54705                           | proved                                                                  | M, after bash syntax                                                                                                                                                                                    | -                                                          |
| `file-languages`           | #54706                           | proved                                                                  | M                                                                                                                                                                                                       | -                                                          |
| `tool-input-block`         | #54707                           | pass                                                                    | M                                                                                                                                                                                                       | -                                                          |
| `prompt-fit-screen`        | #54948                           | proved                                                                  | superseded: v2 has no `prompt.max_height`, and a 30-line prompt stays on screen                                                                                                                         | -                                                          |
| `home-layout-options`      | #54949                           | proved                                                                  | L: v2 home screen differs; needs design                                                                                                                                                                 | -                                                          |

## Upstream integration history

Upstream integration is a session activity, not a durable customization. Full
evidence and no-match searches are preserved in the applicable linked session
records.

- `0ac3fad6f` (2026-07-28) - merge `github/dev`.
- `421923926` (2026-08-04) - merge upstream `v1.18.13`.
- `8617f1049` (2026-08-11) - merge upstream `v1.18.16`.
- `9d78ca8c6` (2026-08-15) - merge upstream `v1.18.18`.
- `0a12138e8` (2026-08-29) - merge upstream `v1.18.25`.
- `ca4200381` (2026-08-29) - join patch-equivalent remote ancestry; the tree
  stays unchanged.
- `5b80c26d6` (2026-09-02) - merge upstream `v1.18.27` after reconciling the
  Linux prompt-latency and macOS native-command work.
- `a438486ba` (2026-09-04) - merge upstream `v1.18.28` after reversing and
  reapplying the canonical retry-header delay cap.
- `9f8f2b0b5` (2026-09-04) - merge exact upstream tag `v1.18.29` while
  preserving the canonical retry-header delay cap.
- `2e900eb2b` (2026-09-08) - merge upstream `dev` head `5cd8e68fd`. Upstream
  published no release tag after `v1.18.29`, so this integrates 29 untagged
  commits, including the Astra system prompt.
- `7946757514` (2026-09-22) - start `dev-nowaker` at upstream `dev` head
  `2406400f0` (contains `v1.18.32`) and cherry-pick the 37 first-parent fork
  commits. The tree equals merging `dev` into `master-nowaker`; later bumps
  rebase `dev-nowaker` onto upstream `dev` instead of merging.
- `6636d662fa` (2026-10-04) - rebase `dev-nowaker` onto upstream `dev` head
  `907b3bc518` (contains `v1.18.34`); 61 commits, all patch-identical.
- `6b5b4898ef` (2026-11-01) - merge upstream `v1` head `006d837c50` (tree
  equals `v1.19.5`). The approved mirror merge `74a093fadf` is already
  published on both remotes, so a rebase would need a force-push; bumps now
  merge `github/v1` and the stamp's merge-base stays on the `v1` line.

## Update workflow

1. Merge or rebase source work before editing the forklog.
2. Create one session record for the current session and user workday.
3. Update every applicable feature and link its timeline entry to that session.
4. Link the session back to every feature it changed or re-verified.
5. Preserve `TBD`, confidence labels, and explicit failed searches verbatim.
6. Commit all forklog edits together, unsquashed and above the source head.
7. Include `AI-Session-ID: <full-session-id>` with the standard AI trailers.

A bump installs only through `.vibeterm/build.sh`, whose v1 database guard
gate (`vibeterm-v2-guard gate`) must pass. A red gate means a new v1 or v2
release defeats the guard that keeps a stray opencode v2 from migrating the
live v1 database: fix `_lib/v2-migration-guard` in opencode-tools first, and
never set `OPENCODE_SKIP_V2_GUARD_GATE` to get past it.

After installing, smoke the installed binary on each host with the tracked
`.vibeterm/smoke.sh <binary>` (on m4max: `ssh -n` is wrong here, feed it
with `ssh host 'bash -s -- <binary>' < .vibeterm/smoke.sh`). It runs serve on
an explicit free loopback port in a scratch HOME and kills the server itself.
Never write an ad-hoc smoke that runs `serve --port 0` (opencode tries 4096
first, the address portless opencode hands its plugins) or backgrounds a
shell function (`$!` is then the subshell, and the server is orphaned): one
such smoke held m4max's 127.0.0.1:4096 from 2026-11-01 to 2026-11-05 and
swallowed an OMO parent wake.

Work continuing after midnight belongs to the evening's workday. A feature
starts on its first user workday; a session record uses that session's workday.

## On-demand search outside repositories

Source: `packages/core/src/filesystem/search.ts`. A Location without `vcs`
uses ripgrep rather than creating fff's permanent recursive watcher. Its
`find` waits for a fresh scan per request, keeping the existing 100,000-file
scan bound, fuzzy matching, directory path suffixes and default 50-result
limit. Empty/whitespace queries list entries. Git roots and Git worktrees
keep the existing fff path, including the explicit disable/unavailable
fallback. No extra Git probe or timer is added.

`glob` and `grep` retain the existing on-demand ripgrep adapter, including
scoped paths, limits and nested ignore rules. Discovery skips hidden files;
explicit glob patterns and grep can match hidden files. Directory discovery
derives parents of discovered files, as the existing ripgrep fallback does.

Worktree evidence from `ses_ecc45c623ffecHtWFB24tFBP1n`, base `a100f85998`,
branch `container-search`:

- With only search.ts restored byte-identically to `a100f85998`, the final
  eight-case suite in a clean environment has 1 pass, 7 fail (exit 1):
  first results, creation/rename/directory freshness, scoped grep, empty
  query and ignored-tree discovery. Restoring the committed fix gives
  8 pass, 0 fail. Empty-query listing also has its own pre-fix failure.
- After changes: filesystem, location-filesystem, location and location-layer
  tests 54 pass, 0 fail;
  `bun typecheck` in `packages/core` exits 0.
- Retained Linux driver: `packages/core/script/search-watch-proof.ts`;
  worker: `packages/core/script/search-watch-worker.ts`. Run from
  `packages/core` with a clean environment and an empty scratch HOME:
  `env -i PATH="$PATH" HOME="$scratch" bun script/search-watch-proof.ts "$output"`.
  The JSON output retains each measured thread's CPU and watch counts;
  stdout reports aggregates only. The driver isolates child HOME, XDG and
  tool/plugin stores, kills only its children and removes only its fixture.
- Three repeats, 16 nested Git repositories, 20 directories per each of
  `src`, ignored `build` and ignored `node_modules`; 352 churn files,
  approximately 25 ms between batches, 3 s idle then 3 s churn per process.
- Watched non-repository baseline: 353 watches, 11.31-11.99% of one core
  during churn, busiest thread 9.98-10.66%. Candidate: zero watches,
  0-0.33% total/thread CPU. Repository control: 355 watches, 12.31-14.29%
  total CPU. This is a small synthetic mechanism proof, not a measurement
  of the reported customer tree or its 48,000-watch processes.
- Startup samples include module initialization, searches and the explicit
  one-second settling period. Candidate readiness additionally includes
  mutation assertions; these samples are not a startup-speed comparison.
- Candidate driver also asserts immediate creation, rename, deletion,
  content mutation, directory filtering, scoped glob/grep and empty-query
  listing through the actual service. No customer tree or live tab is used.

Delivery verified by coordinator `ses_eeda1d251ffel81U5Y42j4kb33` on
2026-10-13:

- Oracle approved exact candidate `169d7a138d` with no blocking findings.
  Main independently reran the Linux proof: baseline 353 watches,
  7.93-8.98% churn CPU; candidate zero watches, 0.33% churn CPU.
  These windows contain no search requests and measure background work,
  not request latency or a search-performance SLA.
- Rebased onto local `dev-nowaker` (already current), fast-forward merged,
  and pushed `169d7a138d` to both fork mirrors; remote tips verified.
  Normal push hooks passed all 30 workspace typecheck tasks.
- Desktop built independently from the clean candidate with tracked
  `.vibeterm/build.sh`. The mandatory v1 migration guard gate passed against
  built v1, `opencode-ai@1.19.0` and `@opencode/cli@2.0.27`; installed version
  `1.19.0-vt-275-dfb56f76c7`.
- An isolated installed-binary HTTP server verified immediate initial
  discovery, creation, rename, deletion and empty-query listing through
  `/find/file`. Scratch was outside every repository so upward Git discovery
  selected the non-repository path. No production state was used.
- m4max independent build/install/QA remains blocked on an available
  authorized remote execution transport; question
  `qst_13411df28001mxjyIukRVnblcv` records the unblock choices.
- No active DreamHost tab, default Vibeterm server or Meridian was restarted.
  Existing tabs retain their loaded code until their owners arrange graceful
  pickup. No live-tree CPU or watch reduction is claimed.

## Per-run abort provenance

Requested by `ses_ebc7292d6ffe0m5W6cH7M4vIPv`, coordinated with TUI owner `ses_ef8235798ffejGr4sa22eXmVNv`; server delivery owned by `ses_eeda1d251ffel81U5Y42j4kb33`. Implementation session `ses_eb88b23e0ffel0OTb0SfRWcxFq`, branch `abort-cause`, base `931f3a854a`, upstream v1 base `dfb56f76c7`. Existing assistant errors could not distinguish explicit cancellation from instance teardown. Server commits `b3b8e00fe1`, `ae7260485d`, `d96ede7572` and `17dd5f13b8` add optional metadata without changing `error.name = "MessageAbortedError"` or `error.data.message`; `2755c68f92` mechanically refreshes the previously stale OpenAPI snapshot, including existing non-abort contracts.

- `error.data.cause`: `cancel` for explicit cancellation, `dispose` for instance teardown. Schemas also accept `killed` for Vibeterm-written rows; OpenCode does not emit it. Legacy rows may omit all new fields.
- `error.data.dispose`: optional `exit`, `reload`, `config` or `api`, only with `cause = "dispose"` when the caller knows the source. Other teardown omits the detail.
- `error.data.requester`: optional `tui`, `tui-revert` or `api`, only with `cause = "cancel"` when supplied. Server plumbing accepts `SessionPrompt.cancel(sessionID, { requester })`; HTTP input/defaulting and SDK/TUI callers are the TUI owner's separate follow-on, not part of this server delivery; delivered in [Record who requested a cancel on the aborted row](./features/2026-10-16-abort-requester.md).
- Stable seams: canonical `packages/schema/src/v1/session.ts` AbortedError fields, Core's shared schema fields, `Runner.make` admission `prepare` and serialized `cancelWith`, `SessionAbort.Current`, `SessionRunState` disposal observer, both processor and prompt interruption finalizers, and the worker/global/API disposal call sites. Metadata belongs to one admitted run; the first cancellation/disposal claim wins and replacement work gets a fresh cell.
- Generated artifacts: `packages/sdk/js/src/v2/gen/types.gen.ts` and `packages/sdk/openapi.json`; `packages/client` generation produced no changes. Regenerate rather than hand-edit them on future schema changes.

Oracle `ses_eb857fecfffePYcIRK3Ddw47ht` approved exact candidate `2755c68f9299884bfaa8910f5968e18ac4d30c67`. Main independently ran 31 runner/run-state/real-HTTP tests and 86 prompt tests (one existing skip), plus package typechecking. The initial prompt run exceeded a 180-second outer command limit; its complete rerun passed in 169 seconds. Known baseline broad-suite `OwnerBusy`, event-manifest and public OpenAPI `SessionBusyError | OwnerSealed` assertion failures are not claimed fixed. Source tests cover supplied requesters, early interruption, cancel/dispose races, legacy and reserved `killed` decoding; actual worker exit/reload was source-reviewed, not interactively exercised.

Source was fast-forward integrated and pushed to both fork mirrors at `2755c68f92`. Both hosts' own tracked builders installed `1.19.0-vt-340-dfb56f76c7`. Mandatory v1 migration guard passed: desktop tested npm v1 `1.19.3` and v2 `2.0.32`; m4max used sanctioned cached v1 `1.19.0` and v2 `2.0.29` because its disk-reserve policy refused fresh downloads. No guard was skipped. The Mac build emitted pre-existing shell-completion warnings but installed successfully.

Main exercised both installed binaries through isolated loopback HTTP with synthetic LLM/MCP and scratch HOME/XDG/tool/plugin stores. Five successive turns on one session persisted `cancel`, `dispose/api` via instance disposal, `dispose/api` via global disposal, `dispose/config`, then `cancel` with no stale disposal/requester fields. Initial/create/rename/delete/empty-query search and idle MCP release/recreation also passed. Reports: desktop tool scratch `abort-installed-qa/run-vDx099/result.json`; m4max `abort-installed-qa/run-ssK9hc/result.json`. The earlier m4max container-search proof passed on installed vt333 (`run-3ynfZG/result.json`), closing its historical transport blocker. No live TUI, serve unit, default Vibeterm server or Meridian was restarted; running processes need owner-arranged pickup.

## Inactive HTTP Directory Instances

Source work: `ses_eba1f3afeffe4Y0zOhc01XWVQx`, delegated by `ses_eeda1d251ffel81U5Y42j4kb33`, branch `serve-idle-instances`, base `5b0adef4ce`. This is worktree verification, not an installed-binary or live-server claim; integration, mirror pushes and installation belong to the coordinator.

Source commits: `824049964c` (directory lifecycle and owner reservations), `0f9253818a` (HTTP request-scope leases), `2baaec5ec5` (MCP activity), `4cc239a005` (serve/web setting, schema, SDK and web documentation). The retained proof and this provenance record are committed separately above those source changes.

Attribution correction: `824049964c`, `0f9253818a`, `2baaec5ec5`, `4cc239a005`, `99e5c00a1f` (retained proof) and `72762bc500` (pending OAuth cleanup ownership) mistakenly carry `AI-Harness: Vibeterm cc30ffb3`. The authoritative session context requires `AI-Harness: Vibeterm 606568b7`; that is the correct harness provenance for all six commits. Their human identity, model, tool version, platform and session trailers are unchanged. History is preserved under the assignment's explicit no-amend constraint; this canonical record corrects the attribution without rewriting those commits.

`opencode serve` and `opencode web` read global `server.instanceIdleTimeout` at startup: milliseconds, default `900000` (15 minutes), `0` disables. A directory is disposed after that interval without activity and recreated on its next request. Session/project/message data is retained. TUI/private HTTP handlers do not opt in; an ordinary `InstanceStore.load` pins its entry even if HTTP opened it first. In-process listeners must explicitly pass `instanceIdleTimeout`.

Stable seams:

- `packages/core/src/v1/config/server.ts`: schema, units and default documentation; regenerated SDK `ServerConfig` carries the optional field.
- `packages/opencode/src/cli/network.ts`, `cli/cmd/serve.ts`, `cli/cmd/web.ts`, `server/server.ts`: global-only configuration and explicit listener opt-in, without changing TUI/ACP/private defaults.
- `packages/opencode/src/server/routes/instance/httpapi/middleware/instance-context.ts`: scoped HTTP acquisition. Effect's request scope spans the Node response writer and WebSocket handler; its Web handler transfers that scope to streamed body exit. Lease release is not tied to handler-return time.
- `packages/opencode/src/project/instance-store.ts`: deduplicated boot, per-entry generation identity, admission/disposal barrier and the existing registered finalizers. Disposal commits synchronously only with the same idle revision and zero active holds; new loads wait for finalizers before creating a replacement. A failed boot finalizes partial state before allowing retry.
- `packages/opencode/src/project/instance-activity.ts`: per-context activity, revision and scoped idle wait, with no process-wide idle scan. Persistent/private entries are outside activity fencing. `owner/quiescence.ts` reuses existing activity/fork/promise reservations, so async session runners, shells, tools, background work and interrupted promise preparation keep their directory alive independently of request completion.
- `packages/opencode/src/mcp/index.ts` and `mcp/catalog.ts`: actual MCP operations and notification-triggered catalog refreshes hold activity; tracked network promises retain it until settlement. Existing `InstanceState`/`ScopedCache` invalidation closes transports and descendants. No second process killer is added to production.

Retained regressions:

- `test/project/instance-idle.test.ts`: deterministic clock expiry/renewal, overlapping request scopes, detached work and independent idle directories, interrupted promises, both private/HTTP load orders, disposal settlement, pending/failed boot, failed cleanup and explicit reload.
- `test/server/httpapi-instance-idle.test.ts`: real dynamic-port Node HTTP requests, open responses, complete/cancelled streams, detached work, WebSocket close, failed handlers, absent/disabled policy.
- `test/cli/serve/instance-idle-timeout.test.ts`: global timeout default, override, disable and rejected invalid values.
- Original focused HTTP test failed before implementation: `0 pass, 1 fail`, `completed HTTP instance retained past idle timeout`; the implemented lifecycle passes the same case.

Linux runtime proof, from `packages/opencode`: `bun script/serve-idle-proof.ts <report.json>`, with `--retained-control` for the disabled-policy control. `serve-idle-probe.ts` reads only PID/start identity, liveness and RSS, never environment or raw argv. The driver launches the source CLI on a dynamic loopback port with an allowlisted environment, private HOME/XDG/tool stores, two directories with a real stdio MCP and descendant each, and an actual `prompt_async` turn held by a local mock LLM. All owned children are identity-checked and cleaned; scratch is removed.

- Exact base `5b0adef4ce`, archived source plus the same driver and PID/descendant fixture instrumentation only: identical proof fails `idle MCP scope was retained`, `2 !== 0`. After 2.5 seconds the idle pair still consumes `98299904` RSS bytes; the active pair remains alive too. The configured one-second limit is not implemented on that base.
- Candidate, one-second window: five processes and `823562240` aggregate RSS bytes at load. During the held turn the active MCP pair remains two processes/`100102144` bytes while the idle pair is zero. After the turn settles both MCP pairs are zero, with only the source server left (`699662336` RSS bytes). Another request creates a different MCP PID.
- Disabled-policy control: both pairs remain alive through the idle window and after turn completion; five total processes remain until driver cleanup. These are small synthetic mechanism measurements, not a projection of the reported 47 live directory sets or a source-server heap bound.
- Inherited `TMPDIR` on this host points inside another Git repository. Use `env -u TMPDIR bun test ...` for non-Git fixture tests. The existing `httpapi-public-openapi.test.ts` busy-error assertion fails identically on archived base and candidate (`SessionBusyError` expected, empty reference returned); it is unrelated to this change and remains untouched.
- Broad root-lifetime run: `env -u TMPDIR bun test --timeout 30000 test/server test/project test/mcp test/session/owner-quiescence.test.ts test/lsp/quiescence.test.ts test/cli/serve`: `497 pass, 3 skip, 1 fail`, with only that baseline-confirmed OpenAPI assertion failing. Session prompt/runner/background regression run: `115 pass, 1 skip, 0 fail`. Core and opencode `bun typecheck` pass; SDK regeneration and its TypeScript build pass; changed TypeScript files have no LSP errors.
- A repeat of the final source process proof again kept the active pair and expired the idle pair, then expired the completed turn's pair and recreated a different PID on demand. Both candidate runs and the retained-control run report successful owned-process cleanup. No live API, configuration, database, serve unit, TUI, default Vibeterm server or Meridian instance was modified or restarted.
- Finalizer safety follow-up: the existing process-global pending OAuth map must not be cleared wholesale when one directory expires. Records carry their directory, and `mcp/pending-auth.ts` removes/closes only that directory's captured transports, preserving a replacement record during close. The unchanged global-clear behavior failed both ownership regressions (`0 pass, 2 fail`); selective cleanup passes all three ownership/failure/replacement cases. Full MCP plus idle/config regression run after this follow-up: `98 pass, 0 fail`; opencode typecheck and the actual source-process proof pass again. This narrows cleanup ownership, not the existing OAuth server-name lookup or credential architecture.
- Oracle review of `425240ff80` found a native-promise lease gap in codemode's raced-out MCP calls and OAuth exchanges. `tool/code-mode.ts` holds the actual SDK promise through native settlement; `mcp/index.ts` holds the complete `startAuth` connect-plus-commit and `finishAuth` exchange-plus-commit continuations, including after a waiting Effect fiber is interrupted. The existing exchange error response is preserved. `test/tool/code-mode-idle.test.ts` and `test/mcp/native-idle.test.ts` exercise actual CodeModeTool/MCP methods over real SDK HTTP transports: all five cases fail before the fix (`0 pass, 5 fail`, disposal count `1` expected `0`), then pass with the same held race/connect/exchange/commit inputs. Each case releases native work, waits for settlement, verifies no disposal at 99 ms, and observes expiry at the full 100 ms idle interval. Interrupted token exchange still commits its fixture credentials. The commit hook in the OAuth tests only gates and delegates to the real provider method; token exchange and credential persistence are real. Command from `packages/opencode`: `env -u TMPDIR bun test --timeout 30000 test/mcp test/tool/code-mode-idle.test.ts test/tool/code-mode.test.ts test/tool/code-mode-integration.test.ts test/project/instance-idle.test.ts test/server/httpapi-instance-idle.test.ts test/cli/serve/instance-idle-timeout.test.ts` gives `154 pass, 0 fail`; `bun typecheck` passes. The seven earlier commits remain unchanged; this correction is a focused new commit for re-review, with no build/install or live-state action.

## Portal-owned MCP OAuth callbacks

- Purpose: a phone or desktop browser using Portal can finish MCP OAuth
  without redirecting to its own loopback address or another tab's listener.
- Pending providers keep their PKCE verifier in memory; another process's
  shared credential-store updates cannot replace it during a login.
- `POST /mcp/{name}/auth` accepts explicit `callbackMode: "external"` and a
  per-flow `redirectUri`. This skips the desktop callback listener and retains
  the original state, directory, provider and five-minute expiry in process.
- External completion requires matching state, is claimed before exchange,
  rejects replay/overlap, and commits only through the original pending
  provider. Desktop `authenticate` and legacy manual completion remain.
- Verified source: `1cdfe76abb`, `843f8b658e`. Focused core/API tests:
  50 passed, 174 assertions; package typecheck passed. Fixtures validate exact
  client registration, redirect URI and S256 PKCE, including external login
  followed by desktop reauthentication.
- `93993bfd5d` (2026-11-27): an external start replaces a manual flow left
  unfinished in the same process instead of refusing it, since nothing
  expires a manual flow; only another external flow still blocks it.
- Candidate `1.19.0-vt-371-dfb56f76c7` passed the canonical database-safety
  gate and an isolated compiled-server test: connected, one token exchange,
  replay rejected, legacy listener unaffected and owned listeners stopped.
- Portal owns browser cookies and its same-origin launch/callback endpoints;
  Vibeterm pins completion to the original process generation and scope.
  Those companion changes are separate repositories. The source review
  approved coordinated local activation; a real credential-backed iPhone
  acceptance result is not asserted by the synthetic tests.

## Audit and upstream lifecycle

Serve lifetime delivery by `ses_eeda1d251ffel81U5Y42j4kb33`, 2026-10-16:

- Oracle approved runtime `b1eafad48a` after native code-mode/OAuth cancellation
  regressions closed its initial finding. Main independently ran 31 focused
  idle/HTTP/OAuth/config tests and five native-settlement cases; all passed.
  Package types and all 30 workspace push-hook tasks passed.
- The runtime was rebased onto local primary, fast-forward integrated and
  pushed to both mirrors. The tracked builder installed
  `1.19.0-vt-319-dfb56f76c7`; mandatory v1 guard passed against the built
  binary, npm `opencode-ai@1.19.3` and `@opencode/cli@2.0.31`.
- Installed-binary HTTP proof used four synthetic directories and a 1000 ms
  global idle window: warmed five processes / 665176 KiB aggregate RSS became
  one server / 538100 KiB after five seconds; MCP descendants went from four
  / 267876 KiB to zero. Cleanup verified zero owned processes. Independent
  vt310 baseline retained all four children. Main source-process proof also
  retained an actual asynchronous turn's MCP pair while another pair expired,
  then expired that pair after the turn. Server heap RSS is not a cold-start
  baseline guarantee. Non-secret installed report is in tools scratch
  `serve-instance-proof/run-gyftn0/result.json`.
- Expiry applies to enrolled, unpinned HTTP contexts. Explicit persistent
  `load`/`provide` consumers, including worktree boot and plugin PTY environment
  helpers, remain pinned; no universal directory-expiry claim is made.
- Live `opencode-serve-tailscale.service` was not restarted and retains its
  vt305 inode. The CPU coordinator received installed version and operator
  restart requirements. No default Vibeterm server or Meridian restart occurred.

December 30 weekly audit: [session record](./sessions/fork-audit.md#december-30-weekly-audit) and [canonical ledger](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#december-30-live-census). Covers `9a2637208f..14e0bfb7b7` (630 commits; `v2-nowaker` unchanged at `168e030634`), with 51 record gaps and 60 commits described without their landed SHA; the next audit starts at `14e0bfb7b7`.

December 23 catch-up audit: [session record](./sessions/fork-audit.md#december-23-catch-up-audit) and [canonical ledger](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#december-23-live-census). Covers `2ef919ec85..9a2637208f` (428 commits) and `de18d15df7..168e030634` (4 commits), with 78 record gaps; the next audit starts at `9a2637208f`.

December 2 weekly audit: [session record](./sessions/fork-audit.md#december-2-weekly-audit) and [canonical ledger](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#december-2-live-census). Verified closure of all 25 November 25 record gaps. The current audit maps 146 v1 and six v2 commits, including the paired duplicate gitlink fixes as one effort, and lists 11 new explanatory-record gaps.

November 25 weekly audit: [session record](./sessions/fork-audit.md#november-25-weekly-audit) and [canonical ledger](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#november-25-live-census). Frozen history covers 60 v1 and 13 v2 commits, with record gaps listed separately from the two missing source-session trailers. The previous Bun-cache record gap is closed. Upstream v1 did not move; selected dev history improvements are partial overlaps only. No patch removal, upstream write or build occurred during the audit.

November 18 weekly audit by [`ses_ea3ec7a53ffeXJgN8sQHkeA52H`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_ea3ec7a53ffeXJgN8sQHkeA52H), reviewed and published by coordinator [`ses_eeda1d251ffel81U5Y42j4kb33`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_eeda1d251ffel81U5Y42j4kb33) after rerunning its validator:

- [Current audit record](./sessions/fork-audit.md#november-18-weekly-audit) links 93/93 anonymous pull details: 74 author PRs, three open / 70 closed unmerged / one merged, plus 19 references. #54578 and reference #55261 closed unmerged; new #63897 fills the freed author slot alongside #63062/#63063. Queue `00-open-slots.md`, entries 01-10 and holds 90-98 were read; prepared heads are not counted as filed. The two November 17 nudges are independently read back, not reposted.
- Frozen v1 source `a59ae25916` contains 73 commits since published `88c474459e`, with 27 source/operations rows and one disclosed operational record gap (`4cd4357861`, cache-sharing behavior only named as another effort's base), closed 2026-11-18 by [its session record](./sessions/2026-11-14-v2-build-shared-bun-cache.md) in `2aebb30032`. Merge `34bccf2103` lacks a trailer but has explicit bash event-order provenance. Current v2 mirrors are `24042aa0df`, newer than the queue's old `17d20080b1` source snapshot.
- The [canonical tools ledger](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#november-18-live-census) owns full current PR fields, source correspondence and private raw/validator receipts. No PR write, patch removal or runtime build/restart was performed; the existing weekly snooze is unchanged.

Historical November 11 audit by the same worker [`ses_ea3ec7a53ffeXJgN8sQHkeA52H`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_ea3ec7a53ffeXJgN8sQHkeA52H) for coordinator [`ses_eeda1d251ffel81U5Y42j4kb33`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_eeda1d251ffel81U5Y42j4kb33) recovers the unfinished November 4 pass before refreshing current evidence. [Recovery and November 11 record](./sessions/fork-audit.md#november-4-recovery-and-november-11-audit) distinguishes retired saved edits, missing old scratch and those dated live checks. Both fork mirrors matched baseline `ad94a7b36d`; the prior publication hold was resolved. The existing weekly schedule is unchanged.

- Current [canonical ledger](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#upstream-pr-ledger): 79/79 successful pull records, 73 author PRs with three open / 69 closed unmerged / one merged, plus six separate references. Open author slots are #54578, #63062 and #63063, all v1; the reported 33 closures are verified unmerged, not upstream landings. All author head branches remain present in the complete fork listing. No PR writes or new slot-selection question.
- Current provenance covers 42 post-November-4 commits, including 16 source/operations rows mapped to existing source sessions and one missing trailer reconciled through its forklog. The original-19 source comparison remains bounded, not a full current semantic-equivalence claim. No patch-disabled regression, patch removal, build or restart was performed.
- FFF #991 is merged with zlob 1.8.0; the exact `fff-bun` stable latest remains 0.11.0 and nightly.9771025 contains the fix, while this fork's manifest/lock pin 0.10.5. The tools-project `.vibeterm/.ignore` workaround is preserved until a fixed bundled version is verified. Current raw evidence and documentation candidates are held for main review; historical delivery snapshots below remain dated.

Historical weekly audit, 2026-10-28 UTC / October 27 America/Chicago, same worker `ses_ea3ec7a53ffeXJgN8sQHkeA52H` for coordinator `ses_eeda1d251ffel81U5Y42j4kb33`:

- The [canonical PR ledger](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#upstream-pr-ledger) preserves the unpublished October 21 tools audit/status corrections and refreshes October 28: 71 author PRs, 34 open, 36 closed unmerged, one merged (#54936 into v1). All 74 prior pull endpoints plus three newly discovered non-author references succeeded, 77/77 total; no new author PRs appeared. A closed/merged status alone is not runtime-equivalence proof. The central RPC-error source corresponds to the fork, but error/serialization edges and separate readiness handling prevent a whole-feature-equivalence claim; no patch-disabled regression or patch removal occurred.
- The eight-commit integration delta has four source/test/mixed and four forklog-only rows, all source-session attributed. Existing feature/session records cover commit-click events, delivered-prompt Vibeterm sections and snapshot cleanup/timing. Live GitLab `6651d53785` and GitHub `5b5c04ba81` integration tips differ; the existing Mark Brown history question remains main-owned. No source refresh, mirror push, patch removal, build or restart was performed by this audit.
- [Current audit record](./sessions/fork-audit.md#weekly-audit-october-28) links exact SHAs, private raw evidence and branch accounting. Current documentation candidates await main review/publication. October 21 fork audit `494eacf8e3` was published; its tools counterpart was retained locally and is explicitly carried forward, not assumed already published.

Historical weekly audit, 2026-10-21 UTC / October 20 America/Chicago, worker `ses_ea3ec7a53ffeXJgN8sQHkeA52H` for coordinator `ses_eeda1d251ffel81U5Y42j4kb33`:

- The [canonical PR ledger](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#upstream-pr-ledger) records 74 successful individual REST checks at 01:32:31.530022Z-01:32:38.261240Z: all 71 author PRs plus three separate references. Complete author search returned 71 PRs on one page with `incomplete_results=false`: 35 open, 36 closed unmerged, none merged. The original 19 remain closed unmerged. Nine additions are open; #54457 closed unmerged and #54503 changed head. No state alone establishes upstream equivalence.
- Integration and both live fork mirrors were independently checked at `9fe6a8dd1f14807cd13e4137ab4b3f2a4679cb56`; the October 14 baseline `193f0da1da89df307eba69ef4cd353227e85406c` has 93 subsequent commits. Local `github/v1` remains `dfb56f76c7637d5d34167bba405fe23f916f37e9`, not the current live upstream v1. Local-ref ancestry is not evidence that integration contains every live upstream commit.
- [Audit session evidence](./sessions/fork-audit.md#weekly-audit-october-21) records this documentation-only pass. The canonical inventory owns full PR fields and source-session reconciliation; the historical 420-commit appendix is unchanged. No patch was removed and no runtime, build, binary, service, tab or schedule was changed. Candidates remain unmerged and unpushed pending coordinator review.

Historical weekly audit by `ses_eeda1d251ffel81U5Y42j4kb33`, 2026-10-14:

- The [canonical PR ledger](https://gitlab.com/Nowaker/opencode-tools/-/blob/master/docs/opencode-patches/README.md#upstream-pr-ledger)
  supersedes the older open-PR snapshot. All 19 previously inventoried PRs
  are closed unmerged at the 01:28:31Z-01:29:12Z REST check; 16 closed on
  October 10. Separate references #41247/#53303 remain closed unmerged;
  #46449 remains merged into upstream `v2`, not `dev`.
- Expanded author search at 01:45:27Z returned 62 unique PRs on one complete
  page: 27 open, 35 closed, none merged. All 43 additions have individual
  REST detail evidence; 17 target `v1`, 26 target `dev`. The canonical ledger
  now includes the new home/syntax/paste/runtime and v2 TUI contributions.
  This supersedes the old 19-PR scope, not the closed status of its members.
- Fetched upstream snapshots: `dev` `89e043b6813c` and v1 `dfb56f76c763`.
  No complete behavior equivalence was established for the old 19 PRs by
  bounded source review; newer PRs received state/merge checks, not a full
  behavior-equivalence audit;
  no carried patch was removed. Changed source paths and PR closure alone
  do not establish that a local behavior is redundant.
- Integration source at capture was `193f0da1da`; `e6abfddbcc..dev-nowaker`
  has 320 commits, 276 not reachable from current upstream v1, and upstream
  v1 has zero commits absent from integration. These are commit-set counts
  across rebased history, not counts of new features. The canonical inventory
  reconciles representative behavior groups with session provenance.
- Named recent local branches were checked by ancestry. Known ACP and
  plugin-error prototypes keep their owner-controlled unlanded/local-only
  dispositions. Upstream-specific home, provisional-prompt and click-control
  branch revisions are not classified as lost fork behavior or proven exact
  equivalents. The historical 420-commit appendix was not rewritten.
- This audit changes records only. No runtime patch, build, installed binary,
  active DreamHost tab, default Vibeterm server or Meridian was changed.
  Existing policy questions and the m4max container-search transport blocker
  remain open. The existing weekly snooze is retained without a duplicate.

- Record every fork-only source commit, including work on retired
  `master-nowaker`, and classify documentation/build/integration commits
  separately from behavior changes.
- Inspect local branches, both fork remotes, and linked worktrees. Distinguish
  patch-equivalent landed content from unique unlanded work; ancestry alone
  does not establish whether a rebased or cherry-picked change landed.
- Link the originating source-work session by full ID. Flag a source-editing
  session without a fork trace separately from a no-edit investigation or an
  OpenCode-tools plugin change. Preserve failed searches and `TBD` values.
- Record upstream PR URL, state, head, base, merge commit, and check time in
  the Vibeterm inventory. A closed PR is not necessarily merged; a merged PR
  is not necessarily present in the upstream base the fork currently runs.
- For each bug/performance fix, keep a test that exercises its actual seam.
  Run the same test with only the behavior patch disabled and enabled. Record
  both commands, tree identities, exit codes, and the behavioral failure.
  Missing imports or compilation failures do not prove the original defect.
- Add a missing regression test before declaring a fix verified. Do not weaken
  or delete tests to make either run pass. Keep unavailable checks explicit.
- Reassess every carried change against current upstream source and its
  user-visible purpose. Remove an upstream-equivalent patch only after its
  regression passes without that patch; retain the supersession record.
- Perform removal through the normal linear `dev-nowaker` integration,
  preserving unrelated commits and the deliberate retry-header divergence.
  Push fork changes to both remotes and follow the host build/restart contract.
- Submit an upstream bug fix only after a clean day live. Keep upstream
  commits free of AI trailers; put required attribution in the PR's final
  body line per `/home/nowaker/projekty/forks/AGENTS.md`. Keep full AI trailers
  on forklog commits on `dev-nowaker`.
- Check all inventoried upstream PRs weekly through the coordinator's durable
  schedule, update the Vibeterm inventory, and record source-backed upstream
  supersession here. Coordinate with an existing feature owner before edits.
