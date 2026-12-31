/**
 * Every `[vibeterm_metadata]` delivery Vibeterm writes into a session as a
 * user-role message, and whether the words under the block are a human's.
 *
 * THE ONE LIST. A user row is not a human prompt just because opencode stored
 * it as `role: user`: most metadata deliveries are machines talking - a hand-off
 * from another session, a scheduled wake-up, a watchdog's recovery prompt. Two
 * kinds carry a person's own words even though Vibeterm wrote the row: an
 * answer to an async question, and terminal output a person chose to send.
 * Every reader that counts, filters or displays prompts asks this list, so a
 * new delivery is classified once, here, for all of them.
 *
 * KEYED BY THE BLOCK'S `call:`, or by `source:` for the two producers that
 * write no `call:`. An identifier missing from this list is NOT assumed to be a
 * machine: the row falls through to the genuine-prompt gate, because a block a
 * person pasted or quoted is their content and positive provenance is the only
 * safe basis for discarding one.
 *
 * A new producer of a metadata block adds its identifier here in the same
 * change; `vibeterm-opencode-client/AGENTS.md` says so.
 */

/** The notice that tells a sender its queued delivery failed (`../delivery-inbox/watch-receipts.ts`). */
export const DELIVERY_FAILURE_CALL = "vibeterm_delivery_failure";

/** The two ways a delivery can carry a human's own words. */
export type HumanDeliveryKind = "answer" | "paste" | "typed";

export interface VtDelivery {
  /** Set when the words under the block are a person's; absent for a machine's. */
  readonly human?: HumanDeliveryKind;
  /** The short label a transcript dump shows in place of a machine delivery. */
  readonly tag?: string;
  readonly transport?: boolean;
}

export const VT_DELIVERIES: Readonly<Record<string, VtDelivery>> = {
  vibeterm_async_question: { human: "answer" },
  'vibeterm system help': { human: 'answer' },
  "vt-paste-terminal": { human: "paste" },
  "vt-copy-terminal": { human: "paste" },
  "vibeterm repository setup": { human: "paste" },
  /* Questions a person forwarded into a new tab's composer: they read, edit
     and submit the text themselves, as they do a terminal paste. */
  "vibeterm question forward": { human: "paste" },
  /* The same forward delivered to a session: the instruction is the person's. */
  vibeterm_question_help: { human: "paste" },
  vibeterm_api_prompt: { human: "typed", transport: true },
  vibeterm_api_queue_prompt: { human: "typed" },
  vibeterm_send_there: { human: "typed", transport: true },
  voice: { human: "typed", transport: false },

  vibeterm_spawn_session: { tag: "vtss" },
  vibeterm_prompt_session: { tag: "vtps" },
  vibeterm_system_question_auto_forward: { tag: "vt-system-question" },
  vibeterm_ask_session: { tag: "vt-side-question" },
  vibeterm_omo_task_resume: { tag: "vt-task-resume" },
  /* OpenCode's own note above the messages a chosen compaction held back (`cutNote` in its session/compaction.ts). */
  compaction_cut: { tag: "compaction" },
  vibeterm_notify_session: { tag: "vtns" },
  /* Machine notices to one session from one source, combined (`../vibeterm-orchestration/notice-outbox.ts`). */
  vibeterm_coalesced_notices: { tag: "vt-notices" },
  [DELIVERY_FAILURE_CALL]: { tag: "vt-delivery-failure" },
  vibeterm_worktree_lifecycle: { tag: "vt-worktree" },
  vibeterm_repository_history: { tag: "vt-history" },
  vibeterm_schedule_prompt: { tag: "vtsp" },
  vibeterm_callback: { tag: "vt-callback" },
  vibeterm_compact_session_and_continue: { tag: "vtcsc" },
  vibeterm_compact_session: { tag: "vt-compact" },
  vibeterm_restart_tab: { tag: "vtrt" },
  vibeterm_abort_turn: { tag: "vtat" },
  vibeterm_abort_session: { tag: "vtas" },
  vibeterm_pause_turn: { tag: "vtpt" },
  vibeterm_unpause_turn: { tag: "vtupt" },
  vibeterm_held_prompt: { tag: "vt-held" },
  vibeterm_bash_exit: { tag: "vt-bash-exit" },
  vibeterm_bash_lines: { tag: "vt-bash-lines" },
  vibeterm_bash_stopped: { tag: "vt-bash-stopped" },
  vibeterm_monitor_event: { tag: "vt-monitor" },
  /* OMO's own notices about subagents and monitors, in the form `../background-notice` describes. */
  background_task: { tag: "omo-task" },
  background_reminder: { tag: "omo-reminder" },
  vibeterm_queued_action_outcome: { tag: "vt-approved-action" },
  vibeterm_unarchive_notice: { tag: "vt-unarchive" },
  vibeterm_user_message: { tag: "vtum" },
  vibeterm_session_move_request: { tag: "vt-move" },
  vibeterm_session_move_completed: { tag: "vt-move" },
  vibeterm_session_move_not_moved: { tag: "vt-move" },
  vibeterm_transfer_session: { tag: "vt-transfer" },
  vibeterm_session_revival: { tag: "vt-revival" },
  vibeterm_restore_reping: { tag: "vt-reping" },
  /* The note left when a cyber-flagged turn is retried on anthropic-cybersec (`../cyber-escalation`). */
  vibeterm_cyber_escalation: { tag: "vt-cyber-escalation" },
  vibeterm_permission_timeout: { tag: "vt-permission-timeout" },
  vibeterm_permission_outcome: { tag: "vt-permission-outcome" },
  "vibeterm restart": { tag: "vt-restart" },
  "vibeterm outage watchdog": { tag: "vt-outage-watchdog" },
  "vibeterm rate-limit rescue": { tag: "vt-rate-limit" },
  "vibeterm ff-merge unblock": { tag: "vt-ff-merge" },
  "vibeterm stalled-loop recovery": { tag: "vt-stalled-loop" },
  "vibeterm tool-call recovery": { tag: "vt-tool-recovery" },
  "vibeterm secret response": { tag: "vt-secret" },
  "vibeterm untitled rename": { tag: "vt-untitled-rename" },
  /* Turn-stop notes (`../turn-stop`), keyed by what ended the turn. */
  vibeterm_close_tab: { tag: "vt-turn-stop" },
  vibeterm_archive_session: { tag: "vt-turn-stop" },
  vibeterm_move_session: { tag: "vt-turn-stop" },
  vibeterm_watcher: { tag: "vt-turn-stop" },
  "vibeterm-api": { tag: "vt-turn-stop" },
  "close-and-archive": { tag: "vt-turn-stop" },
  "close-tabs": { tag: "vt-turn-stop" },
  processes: { tag: "vt-turn-stop" },
  "project-move-tab": { tag: "vt-turn-stop" },
  "restart-outdated-now": { tag: "vt-turn-stop" },
  "restart-outdated-when-idle": { tag: "vt-turn-stop" },
  "session-clean.ts": { tag: "vt-turn-stop" },
  "vt-close-tab.ts": { tag: "vt-turn-stop" },
  /* `source:` rather than `call:` */
  "vibeterm meridian restart": { tag: "vt-meridian-restart" },
  "vibeterm tmux restart": { tag: "vt-tmux-restart" },
  "vibeterm tab restart": { tag: "vt-tab-restart" },
  "vibeterm lost unpause": { tag: "vt-lost-unpause" },
  "vibeterm session priority": { tag: "vt-priority" },
  "meridian-exhausted": { tag: "vt-meridian-resume" },
  /* What failed on the way to a model, for the session that owns such errors (`../carry-on/reports.ts`). */
  "vibeterm carry-on": { tag: "vt-carry-on" },
  "ai-access": { tag: "vt-ai-access" },
  "vibeterm-unstucker": { tag: "vt-unstucker" },
  "anthropic-hallucinated-tool-calls-guard": { tag: "vt-tool-call-guard" },
  /* A note a settings master relayed from a restricted companion whose own text carried no block (`../machine-routing/restricted-poll.ts`). */
  vibeterm_restricted_relay: { tag: "vt-relayed" },
  /* An inbound webhook (`vibeterm-api/hooks.ts`): a CI system or other app talking. */
  "vibeterm hook": { tag: "vt-hook" },
  vibeterm_meridian_redelivery: { tag: "vt-redelivery" },
  /* Hand-offs an audit's own script wrote to the sessions it asked, in stored history only; nothing here produces it. */
  audit_owner_dispatch: { tag: "vt-audit" },
};

function deliveryOf(identifier: string): VtDelivery | undefined {
  return Object.hasOwn(VT_DELIVERIES, identifier) ? VT_DELIVERIES[identifier] : undefined;
}

/** True for an identifier that names one of Vibeterm's machine deliveries. */
export function isAutomatedVtCall(identifier: string): boolean {
  const delivery = deliveryOf(identifier);
  return delivery !== undefined && delivery.human === undefined;
}

/** How a delivery carries a person's words, or undefined when it does not. */
export function humanDeliveryKind(identifier: string): HumanDeliveryKind | undefined {
  return deliveryOf(identifier)?.human;
}

export function isTransportVtCall(identifier: string): boolean {
  return deliveryOf(identifier)?.transport === true;
}

/** The dump label of a machine delivery, or undefined for any other. */
export function automatedVtTag(identifier: string): string | undefined {
  return isAutomatedVtCall(identifier) ? deliveryOf(identifier)?.tag : undefined;
}
