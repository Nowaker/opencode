# End every tool call that runs past a time limit

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `tool-timeout` (fork), `tool-call-limit` (upstream PR), `fix/tool-limit-ends-call`
- First local commit: `d107564059`
- Current local commit(s): `d107564059`, `fd28603b98`, `07f983c2ec`, `97ec45c2ab`, `22a073f679`, `65823de856`, `62a633bb03`, `b8db0199a8`, `436618c6f4`, `f54414e2d8`, `d750d0765e`
- Upstream base when introduced: `dfb56f76c7` (upstream `v1`, `v1.19.0`)
- Last checked against upstream: `dfb56f76c7`
- Upstream PR: [anomalyco/opencode#54503](https://github.com/anomalyco/opencode/pull/54503)
  (base `v1`, head `Nowaker:tool-call-limit` = `49691d403e`); closes #53433

## Original request

> Build a hard time limit on every tool call into our opencode fork
> (/Volumes/projects/webapps/opencode, integration branch `dev-nowaker`).
> Document it, open an upstream PR, and install the build on m4max and
> desktop. The user approved this design.

The full design (resolution levels, built-in exemptions, bash interaction, a
"no limit" value, the plugin and MCP declarations) is in the spawn prompt of
`ses_ed5bde150ffepnn3xqxHaucDLN`.

## Goals

- A tool call still running past its limit ends like an abort: the part
  becomes `error` naming the limit and its source, and the turn continues.
- The most specific setting wins: `tool_timeout.<tool>`, then the provider's
  default (plugin `tool({ timeout })`, MCP `tool_timeout`, built-in
  exemptions), then `tool_timeout.default`, else 30 minutes.
- `question`, `task` and `call_omo_agent` have no limit unless configured.
- `read`, `write`, `edit`, `grep` and `glob` default to 10 minutes, or a lower
  `tool_timeout.default`; a higher default or `false` does not lift them.
- bash's own `timeout` raises its limit unless `tool_timeout.bash` is set.

## Non-goals

- Bounding model streams (#53747) or subagent budgets (#46461).
- A per-tool MCP hint: the MCP spec has none, so the server entry is the
  provider level.

## Rationale and constraints

- A `vibeterm_prompt_session` plugin tool hung for 2.5h because nothing ended
  it. Across 616k completed calls, everything but shell, subagent and
  human-wait tools finished by 2.6m at p99.9, and every call in that group
  over 30m was a hang. `task` is legitimately long (p99 47m, 3 over 8h), and
  `question` legitimately waits up to 105h.
- `false` means "no limit", following the provider `timeout` convention.
- Waiting on a permission prompt is held off the clock (`ToolTimeout.Call.hold`).
- The error rejects without waiting for the tool to notice the abort, so a
  tool that ignores `context.abort` still ends on time.
- On 2026-12-26 a `bash` call with a 30 s timeout held up a release session for 34 minutes (`ses_e4b73636bffe`). Its process was gone, the call did not return at its own timeout, and the error of the 30-minute limit never reached the turn, because the model's stream stood still in the middle of the next call. Which of bash's waits it hung in is not known.
- bash's own `timeout` ends the call and not only the first wait. After it, reading the rest of the output, waiting for the exit, stopping the command and saving long output have 5 s together (`FOREGROUND_RESULT_LIMIT_MS`). Then the call fails with the reason and the output so far, and the job registry cleans up. A command that ended, but whose output never did, keeps its exit code and reports the output as lost: an error would read as if it had to run again. Closing the process is bounded as well, or the job would keep its place and hold up a restart. A process whose exit event is missing is looked up by its pid. A command that still runs moves to the background as before, and one the user moved is not touched. Announcing such a move is not bounded.
- A call that passed its limit is written directly once the stream has announced it, with its error, or with its result if the command was stopped (`timedOut`), and not only when the stream brings it. The first of the two wins, and nothing that comes later changes it. Its error says that it may have taken effect.
- The processor knows what runs and what has ended from the tools' `execute`, not from the stream: the SDK can start a call whose events have not arrived. A call that waits for a permission runs. A call the provider runs itself passes no `execute`, so that one counts from its announcement to its result.
- A call that is over never counts as running. It is taken off the list before its end is read: reading checks what the tool returned or threw, and that can fail. Then the call ends with an error that says it may have taken effect. Every attempt starts with an empty list, because a call the provider ran for a broken attempt never ends.
- Keep the provider's `chunkTimeout` (five minutes without a byte by default) and the WebSocket idle limit separate from the session's silence watchdog. Keepalives can keep the transport alive without bringing a model event. Responses can keep a hosted call hidden until its result arrives, so a request that permits long-running provider work cannot enable the ordinary-result watcher.
- Giving up is one step: the check that nothing runs also keeps any further call from starting. Then the stream ends, and after that the results it never brought are stored. The calls it never announced come last, in the order they started.
- No end is written before the call's announcement while the stream lives: the SDK can run a call before the step has read what stands before it. Written early, a call stood in front of the reasoning it followed, and skipped the check for repeated calls. A person who is asked by that check is waited for like for any other permission.
- Once a local tool hits its limit, the existing watcher applies on every route. It can cut after five minutes of silence in the middle of receiving another call, or while a result has not been stored, provided no tool is running and no tool call is being announced. This branch uses the original event-arrival and result timing; the final request classification does not gate it.
- The separate ordinary-result watcher can cut after five minutes without model events following a completed tool or a command moving to the background, while no call runs and no event is being handled. It measures from the last handled event or tool completion. A model still thinking can be cut off, but finished results are kept; see [the retry in a new step](./2026-12-23-retry-after-tool-ran.md).
- Only the ordinary-result watcher requires a positively known inference route and a final outgoing tool list that rules out long-running provider work. Direct Anthropic, trusted Meridian, and owned OpenAI and ChatGPT/Codex routes qualify; an arbitrary compatible endpoint does not. Unknown tools (including Responses `custom`), unreadable bodies, hosted web search, code execution, computer use, file search, image generation and remote MCP leave this branch off. OpenAI and Anthropic ToolSearch, `defer_loading` alone and local StructuredOutput stay eligible. Retries and fallbacks start with a fresh verdict and ordinary silence clock. Codex classifies the final WebSocket object before serialization; HTTP senders reuse a decoded body when one is already available.
- Ordinary OpenCode Claude passthrough adds ToolSearch only in its SDK built-in catalog; StructuredOutput is a separate local schema-backed declaration, not provider work. Internal non-passthrough WebSearch routes do not go through OpenCode step processing. In the observed three-day sample, 93.4 seconds was the maximum among 493 successful streams with a recorded deferred-tool invocation. This is a bound on that sample only, not on all tool lookups or future requests.
- Finished local results are recovered whether the stream ends normally, fails, or is stopped. A call with no final tool input is kept in the transcript but not replayed to the model. The recovery and hosted-only stop commits precede the new watchdog and keep the old limit-only silence watch.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `d107564059` | 2026-10-11 | Limit resolution and enforcement | `packages/opencode/src/tool/timeout.ts` (`ToolTimeout.resolve`, `ToolTimeout.run`) |
| `d107564059` | 2026-10-11 | Every tool path wrapped in `guard` | `SessionTools.resolve` in `packages/opencode/src/session/tools.ts` |
| `d107564059` | 2026-10-11 | `tool_timeout` config record | `ConfigV1` in `packages/core/src/v1/config/config.ts` |
| `d107564059` | 2026-10-11 | MCP server `tool_timeout` | `packages/core/src/v1/config/mcp.ts`, `McpTool.toolTimeout`, `ConfigV2Compat` `Server` |
| `d107564059` | 2026-10-11 | Plugin `tool({ timeout })` | `packages/plugin/src/tool.ts`, `fromPlugin` in `tool/registry.ts` |
| `d107564059` | 2026-10-11 | bash per-call raise | `Tool.Def.callTimeout`, `ShellTool` |
| `fd28603b98` | 2026-10-15 | 10-minute built-in default for the file tools, ripgrep aborted with the call | `FILE_TOOL_MS`/`FILE_TOOLS` in `tool/timeout.ts`; `signal: ctx.abort` in `tool/grep.ts`, `tool/glob.ts` |
| `d107564059` | 2026-10-11 | Docs and SDK | `config.mdx#tool-time-limits`, `custom-tools.mdx#time-limit`, `mcp-servers.mdx`, `plugins.mdx`, `tools.mdx`, v2 `types.gen.ts` |
| `07f983c2ec` | 2026-12-19 | a call its limit ends releases its owner admission even if the tool's promise never settles, and logs "owner admission released for a tool call still running after it was ended" | `OwnerQuiescence.toolCall` in `packages/opencode/src/owner/quiescence.ts`, used by `fromPlugin` in `tool/registry.ts` and the MCP path in `session/tools.ts`; `OwnerQuiescence.promise` deliberately unchanged (preparation keeps holding); test "a plugin tool that never finishes ..." in `test/session/prompt.test.ts` |
| `97ec45c2ab` | 2026-12-26 | bash's own timeout ends the call | `withinGrace`, `failUnsettled`, `isExitUnnoticed` in `packages/opencode/src/tool/shell.ts` |
| `22a073f679` | 2026-12-26 | the limit's error is recorded without the stream, and a stalled stream is given up after it | `ToolTimeout.ExceededError`; `stalledStream` in `session/processor.ts` |
| `65823de856` | 2026-12-26 | saving, teardown and lost output within the grace; `timedOut` | `save`, `outputLost` in `tool/shell.ts`; `forceKillAfter` in its `cmd` |
| `62a633bb03` | 2026-12-26 | calls followed at their `execute` | `follow`, `storeEnd`, `stalledStream` in `session/processor.ts` |
| `b8db0199a8` | 2026-12-26 | calls the provider runs, giving up in one step, one hold for storing an end | `stalledStream`, `giveUp`, `storeEnd`, `HeldToolPermit` in `session/processor.ts` |
| `436618c6f4` | 2026-12-26 | an end waits for the announcement | `announced`, `handleStreamed`, `storeOverdue` in `session/processor.ts` |
| `f54414e2d8` | 2026-12-27 | one declared metadata type for all results of `bash` | `Metadata` in `tool/shell.ts` |
| `d750d0765e` | 2026-12-27 | a call that is over never counts as running: an end that cannot be read, a provider's call of a broken attempt | `follow`, `UNREADABLE_END`, `executing` in `session/processor.ts` |

## Verification

- Follow-up, desktop: hosted and unknown half-input tests failed on the old review tip and passed after restoring the limit watcher; the old compatible Responses endpoint verdict was incorrectly eligible and the new verdict is unknown. On a 5,000,141-byte Responses body, a local no-network HTTP observer benchmark (100 timed iterations after 20 warmups) measured 1.8310 ms median parsing the old serialized body versus 0.0068 ms with the new path reusing an already decoded object; this does not measure network time, serialization, or the initial decode.
- 2026-12-31, desktop: the outgoing-body tests cover the ToolSearch exceptions, permission filtering, StructuredOutput, native lowering, Anthropic MCP, hosted and unknown declarations, and an opaque transport rewrite. The Responses parsers are exercised over loopback SSE: true hosted web search survives 301 seconds on the test clock, and a native function-only request can time out. Reversing the ToolSearch and web-search classifications failed the wire assertions; misclassifying hosted web search as safe also cut the parser test off at five minutes. The Codex loopback checks count WebSocket frames and HTTP fallback requests individually, not the handshake.
- 2026-12-26, m4max: `shell-drain` has a call whose output never ends, one whose process is gone without an exit event, one whose command cannot be stopped, one whose long output cannot be saved, and a command that never closes. All of them outlive their limit, or keep their place, without the fix. `prompt.test.ts` ("stalled stream") has a stream that brings nothing of the ended call, its error, or a late result, one after a command stopped at its limit, and one beside which a call runs that the stream never announced, or that waits for a permission, or that the provider runs. A late result comes after the end is stored. Calls that end before their announcement stand where the stream puts them, are checked once if they repeat, and come last if they are never announced. They also read the call/result pairs of the next request. Without the fix none of these turns goes on.
- 2026-12-26, m4max, an engine run from source with the real AI SDK and a scripted provider: a `bash` call past a 4 s limit, then half a call and only keepalives. The call was an error after 8 s, the next request went out after 308 s with that error in it, the half call was "Tool execution aborted", and the command had run once. The same with a command stopped at its own timeout of 4 s: its result was stored after 8 s and the next request, with that result, went out after 307 s.
- 2026-12-27, GitHub runners (Linux), [`f54414e2d8`](https://github.com/Nowaker/opencode/actions/runs/52040832535): types clean, 10,452 pass, and the 53 failures are those of the baseline `e351c93275`.
- `d750d0765e` has not run yet, nor have its two tests in `prompt.test.ts` ("whose result cannot be read", "a repeated request is given up like the first one").
- `bun test test/tool/timeout.test.ts test/session/tools.test.ts test/tool/registry.test.ts test/tool/code-mode.test.ts test/tool/code-mode-integration.test.ts` - 87 pass, on both `dev-nowaker` and upstream `v1`.
- `bun test test/session/prompt.test.ts -t "limit|tool_timeout"` - 3 pass (hanging `.opencode/tool` ended at its limit with the turn continuing; bash raise; `tool_timeout.bash` cap).
- `bun typecheck` in core, opencode, plugin, sdk/js - clean.
- Installed m4max binary `1.19.0-vt-212-dfb56f76c7` with scratch XDG dirs, a never-finishing plugin and a scripted OpenAI-compatible endpoint: declared 3s, `tool_timeout.default` 2s and a 1.5s per-tool override of `timeout: false` each ended at the limit (3002/2005/1503ms) with the expected error; bash `sleep 3` with `timeout: 10000` completed under the 2s default.

## Timeline

- 2026-10-11 [`ses_ed5bde150ffepnn3xqxHaucDLN`](../sessions/2026-10-11-tool-call-time-limit.md) -
  initial build, upstream PR #54503, installs on m4max and desktop.
- 2026-10-15 [`ses_ebbf8304effeyn1vwapV0HP1Bm`](../sessions/2026-10-15-file-tool-limit.md) -
  10-minute default for read/write/edit/grep/glob, added to PR #54503,
  installs on desktop and m4max.
- 2026-12-19 [`ses_d721526c6ffeaXmV9lPCDxrq2x`](../sessions/2026-12-19-delivered-prompt-profile.md) - a hung plugin or MCP tool no longer keeps the owner busy after its limit ends the call (`07f983c2ec`); vt-895.
- 2026-12-26 [`ses_d61397930ffeCRDTK1d1Eim3W8`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d61397930ffeCRDTK1d1Eim3W8) - bash's own timeout and a stalled stream after a limit (`97ec45c2ab`, `22a073f679`), after the first review `65823de856`, `62a633bb03`, after the second `b8db0199a8`, and after the third `436618c6f4`.

## Current maintenance notes

- On an upstream bump, check that every `execute` in `SessionTools.resolve`
  still goes through `guard` (registry, three MCP resource tools, MCP tools).
- New built-in tools that legitimately wait on a person or a subagent belong
  in `UNLIMITED` in `tool/timeout.ts`; new built-in file tools belong in
  `FILE_TOOLS`.
- The stuck detector's `TOOL_BOUNDS` (opencode-tools
  `_lib/stuck-detector/thresholds.ts`) mirrors the 10-minute file-tool limit.
- Regenerate the SDK with `./packages/sdk/js/script/build.ts` after schema
  changes.

### Upstream integration checklist

- Locate each stable seam in the new upstream tree.
- Classify the customization as preserved, conflicted, superseded, or removed.
- Reverse any deliberate uncommitted patch before merging, then reapply its
  canonical patch afterward.
- Regenerate derived clients or schemas instead of editing generated files.
- Run the feature's focused tests and affected package typechecks.
- Build through the host's canonical installer and verify the installed binary.
- Confirm protected services kept the same PID and start timestamp.
- Link a new timeline row to the current session record.
- Update `Last checked against upstream`.
