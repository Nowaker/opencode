# End every tool call that runs past a time limit

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `tool-timeout` (fork), `tool-call-limit` (upstream PR), `fix/tool-limit-ends-call`, `fix/ended-calls-kept`, `fix/ended-calls-after-saturday`
- First local commit: `d107564059`
- Current local commit(s): `d107564059`, `fd28603b98`, `07f983c2ec`, `97ec45c2ab`, `22a073f679`, `65823de856`, `62a633bb03`, `b8db0199a8`, `436618c6f4`, `f54414e2d8`, `d750d0765e`, `ae548feca6`, `8e641ea010`, `2fc17eb671`, `32053f65e8`, `efeb32041a`, `a1592b8b43`, `73ea37ed33`, `9d5d221155`, `adf0e9bf51`, `744c28764e`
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
- Known gap: a call the provider runs has no limit of ours. If the stream hangs in the middle of one, only the provider's `chunkTimeout` (5 minutes without a byte) or the WebSocket's idle limit ends the step. While keepalives still arrive, as from Meridian on the Claude path, nothing does but a Stop. The only such tool the engine itself offers is OpenAI's `tool_search`.
- Giving up is one step: the check that nothing runs also keeps any further call from starting. Then the stream ends, and after that the results it never brought are stored. The calls it never announced come last, in the order they started.
- No end is written before the call's announcement while the stream lives: the SDK can run a call before the step has read what stands before it. Written early, a call stood in front of the reasoning it followed, and skipped the check for repeated calls. A person who is asked by that check is waited for like for any other permission.
- Whichever way the stream ends, the ends it did not bring are stored first, in the order the calls started, and only then does the clean-up close what is left. The AI SDK delivers everything it has queued before a normal end, a pause or a compaction, but not when the stream fails or a Stop interrupts it: a result was lost there, and a retry did not know that the call had run. A call that still runs is not waited for.
- A call that fails because the end of the stream aborted it has no end of its own, however fast its tool obeys. The clean-up closes it as interrupted, with the note that it may have run. As a plain error it would lose that note, its output so far and its place in Vibeterm's statistics. Its limit still counts as an end.
- A call that runs when the stream ends, but was never announced, gets its place and its input before the clean-up closes it: otherwise the model reads that something may have run, and not what. One that still waited for its snapshot has not run and keeps "Tool execution aborted", with its input.
- In a step that offers no hosted tool, once any call ends, including a command that moved to the background, the stream counts as broken after 5 silent minutes while no call runs. The time counts from the last event handled, the end of a call, or a person's answer to the repeated-call check. This ends the stream as any other break after a tool ran; see [the retry in a new step](./2026-12-23-retry-after-tool-ran.md). `chunkTimeout` does not see such a stream while keepalives arrive.
- Steps whose request offers a hosted tool keep the provider's existing timeout behavior and do not arm this silence watchdog. The Responses adapter can report a hosted call only when it ends; a completed result is not proof that the provider has no other call in flight.
- A model that really thinks silently for more than five minutes after an ordinary tool result can be cut off. This is accepted: the finished call is kept and the turn can continue from its result. The interval is `STALLED_STREAM_MS = 300_000` in `packages/opencode/src/session/processor.ts`, not a user setting. A step without a finished call is left alone, including a repeated request until one of its calls ends.
- Why 5 minutes: no model in our data went on with its answer after a longer silence behind a finished call. The longest silence that ended with more of the answer was 297 s, on 2026-10-04 with Opus 5 at max effort (`msg_10595af6a001Yme20lXpv3M6UN`); whether that was the model or the network is not known. The margin at max effort is thin. Read on 2026-12-26 from two sources on m4max:
  - Stored steps with a call, in m4max's session database: the 300 newest sessions (about 90,000 steps, from 2026-03-23 to 2026-12-26) and the 400 newest at max or xhigh effort (about 42,000 steps, from 2026-09-17 to 2026-12-26). The two overlap; by how much was not counted. Max effort has only about 7,000 steps. Two silences were longer than 5 minutes, and neither brought more of the answer: after 5.4 minutes only the end of the step came (`msg_29e2b0c93001kPO79y8wAnI4M7`, Opus 5.6 high), and after 8.6 minutes the request was sent again (`msg_27262a42d001ED5zRvIH0couOL`, GPT-6.2 Sol xhigh).
  - Meridian's own records of answered requests, from 2026-11-14 to 2026-12-25: 8 of about 142,000 GPT-6.2 Sol requests were silent for 5.2 to 19.4 minutes after their last call, all at xhigh, and then brought only the end of the answer. None of about 69,000 Claude requests was.
  - Not covered: steps and requests that failed, and 14 of Meridian's 51 longest requests, which have no stored step on m4max.
- Meridian's `: ping` every 15 s comes from its own timer. It only proves that Meridian is alive and says nothing about the model, so it does not count as something heard. That is also why a call the provider runs has no limit of ours, see the known gap above.
- The silence counts from the end of an event's handling, and while one is handled the stream is left alone: a write that waits for the database is not the model's silence. What a handler can wait for has a limit of its own, or a person is asked: SQLite's writer (10 minutes, then the step fails), the locks of the step, whose holders wait for nothing but that writer, a client that attaches (5 s for the running writes), a permission (a person), and a plugin's `experimental.text.complete`. That last one had none and gets 5 minutes (`TEXT_HOOK_LIMIT_MS`); after them the text stays as the model wrote it. The hook then also gives back its place in the owner, as a tool call does, or the engine would never count as quiet again; the log says that it may still be running.
- What is written once the stream is over goes into the one transaction that closes the step. Written one by one, a result could use up the minute that a Stop leaves while another process held the database, and the step was then closed with "interrupted" for a call that had finished. After a Stop that transaction is tried once more, for about 5 s. If the database stays taken, the step is left without its end, as before. A compaction sends several requests with one processor, so each of them starts without the parts and the running calls of the last one.
- A call without a result is waited for a moment longer while the step closes (250 ms, a command longer). Right before it is closed as interrupted, its end is looked at once more, so that a result which arrived meanwhile is kept. That is rare: a tool that ends after the abort stores its result itself. It matters for one that had just looked for the abort, and for one that passes its limit while the step closes.
- Once the provider has run a call in a step, a broken stream does not repeat the request, see [the retry in a new step](./2026-12-23-retry-after-tool-ran.md).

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
| `ae548feca6` | 2026-12-26 | a finished call keeps its result however the stream ends | `storeEnds` in `session/processor.ts` |
| `8e641ea010` | 2026-12-26 | the watch covers every step in which a call has ended | `callEnded`, `heardAt`, `stalledStream` in `session/processor.ts` |
| `2fc17eb671` | 2026-12-26 | a stopped call reads as interrupted and keeps its input; each attempt is watched afresh | `follow`, `storeEnd`, `callEnded`, `receiving` in `session/processor.ts` |
| `32053f65e8` | 2026-12-27 | results that the stream did not bring are written with the step's end | `closing`, `storeCall`, `cleanup`, `recordCompletion` in `session/processor.ts` |
| `efeb32041a` | 2026-12-27 | no second request once the provider ran a call | `hostedCalled` in `session/processor.ts` |
| `a1592b8b43` | 2026-12-27 | the silence counts from the end of an event's handling; a limit for the text hook | `handling`, `handleStreamed`, `TEXT_HOOK_LIMIT_MS` in `session/processor.ts` |
| `73ea37ed33` | 2026-12-27 | a compaction's next request starts without what a refused one left | `closing`, `executing` in `process` of `session/processor.ts` |
| `9d5d221155` | 2026-12-27 | a text hook that never returns gives back its place in the owner | `limitedHook`, `releasable` in `owner/quiescence.ts`; `trigger` in `plugin/index.ts` |
| `adf0e9bf51` | 2026-12-27 | a result that arrives while the step closes is kept | `cleanup` in `session/processor.ts` |
| `744c28764e` | 2026-12-27 | storing the end of a call has no way to fail, so the clean-up can do it | `handleCallEnd` in `session/processor.ts` |

## Verification

- On the same port, shortening the silence interval to one second failed the five-minute assertion, and removing the resend flush dropped `meridian.admit` and `meridian.account` from the timing test. These were targeted negative checks on `8f77cf2335`, not a repeat of the original 17-rule proof.
- 2026-12-31, desktop Linux: the port to `after-saturday` (`2f55b3507b`) combines the signed follow-up merge `bdd2746a9c` and the separate Meridian resend fix `676241fccf`. `tsgo --noEmit` passed; `prompt`, `compaction`, `message-v2`, and `processor-meridian` reported 1,019 passed, 2 skipped, 0 failed. The test-only `8f77cf2335` also typechecked and all four hosted-only stream-break tests passed; without the new `takeFailure` guard the error case called the failed-step hook and failed its assertion. Removing both closing paths that recover an undelivered tool result made the announced and unannounced stream-error tests both fail.
- 2026-12-26, m4max: `shell-drain` has a call whose output never ends, one whose process is gone without an exit event, one whose command cannot be stopped, one whose long output cannot be saved, and a command that never closes. All of them outlive their limit, or keep their place, without the fix. `prompt.test.ts` ("stalled stream") has a stream that brings nothing of the ended call, its error, or a late result, one after a command stopped at its limit, and one beside which a call runs that the stream never announced, or that waits for a permission, or that the provider runs. A late result comes after the end is stored. Calls that end before their announcement stand where the stream puts them, are checked once if they repeat, and come last if they are never announced. They also read the call/result pairs of the next request. Without the fix none of these turns goes on.
- 2026-12-26, m4max, an engine run from source with the real AI SDK and a scripted provider: a `bash` call past a 4 s limit, then half a call and only keepalives. The call was an error after 8 s, the next request went out after 308 s with that error in it, the half call was "Tool execution aborted", and the command had run once. The same with a command stopped at its own timeout of 4 s: its result was stored after 8 s and the next request, with that result, went out after 307 s.
- 2026-12-27, GitHub runners (Linux), the hang fix alone (`f138944130`) merged with the model-choice fix as [`6b432bee62`](https://github.com/Nowaker/opencode/actions/runs/52050050944): types clean, 10,466 pass, nothing red that is not red on the baseline. Its tests in `prompt.test.ts` are "whose result cannot be read" and "a repeated request is given up like the first one"; [taken out by itself](https://github.com/Nowaker/opencode/actions/runs/52049757511), each of the three rules of `d750d0765e` makes one fail.
- 2026-12-26, m4max, `fix/ended-calls-kept`: 26 tests in `prompt.test.ts` pass. A finished call keeps its result at a normal end, an error, a Stop, a pause and a compaction, announced or not; an error and a Stop lose it without `ae548feca6`. A stream that stalls after a call that ended well, delivered or not, after a command that moved to the background, or after a call the provider ran is given up no earlier than 5 minutes after the last thing heard. With the processor of `ae548feca6` such a turn never goes on. Each of the seven rules of the watch was taken out by itself, and a test failed every time.
- 2026-12-26, m4max, `2fc17eb671`: 32 tests in `prompt.test.ts` pass, with a Stop while a tool runs that obeys at once or not at all, announced or not. Six of the new or changed ones fail on `0b989f52c0`. Each of the six new rules was taken out by itself, and a test failed every time.
- 2026-12-26, m4max, an engine run from source on `0b989f52c0` with the real AI SDK and a scripted provider: a command that ended well, then half a call and only keepalives. The next request went out after 307 s, with the result and without the half call. On `bfb2f5f291` none came within 7 minutes.
- Not run on `2fc17eb671`: type check, the whole `prompt.test.ts`, the neighbouring processor files, the larger suites, a real engine.
- 2026-12-27, GitHub runners (Linux), [`66f3bf68ad`](https://github.com/Nowaker/opencode/actions/runs/52041857812), the first run of `32053f65e8` to `adf0e9bf51`: every test file is green or as red as on the baseline `e351c93275`, except `processor-meridian`, whose test still expected the park that `efeb32041a` ends (changed in `13bbdd10a3`). The type check had three errors, fixed in `744c28764e`. Their tests are in `prompt.test.ts` ("busy for longer than a Stop waits", "is not sent again after", "never finished sending when its step ends", "still being written", "never finishes with a text", "arrives while the step closes"), `message-v2.test.ts`, and `compaction.test.ts` ("refused in the middle of its text").
- 2026-12-27, GitHub runners (Linux), `c0a1812ae4`: types clean, 10,487 pass, nothing red that is not red or unstable on the baseline.
- 2026-12-27, GitHub runners (Linux), [each rule taken out by itself](https://github.com/Nowaker/opencode/actions/runs/52047203061) on `c0a1812ae4`: 10 of 13 made a test fail. Three tests stayed green: writing the results one by one, counting a slow write as silence, and not looking at a call's end again. `21c15dec40` changes those tests.
- 2026-12-27, GitHub runners (Linux), [`fff1b946c0`](https://github.com/Nowaker/opencode/actions/runs/52050976777): types clean, 10,488 pass, and one test is red that is not red or unstable on the baseline: "whose result cannot be read". [Taken out by itself](https://github.com/Nowaker/opencode/actions/runs/52052683241), each of the 17 rules makes a test fail. The red test waited for itself: here the first call that ends starts the watch, which then slept on a clock that the test only moves once the other call is stored. In the engine that clock runs. `8d763db42d` lets the call end later, as its neighbours do.
- 2026-12-27, GitHub runners (Linux), `157e440b77`: [types clean and all 387 tests of `prompt.test.ts` pass](https://github.com/Nowaker/opencode/actions/runs/52055923788). [Taken out by itself](https://github.com/Nowaker/opencode/actions/runs/52056940715), each of the 17 rules makes a test fail, and as committed every one of those tests passes. No source changed since `fff1b946c0`, so its full run counts for the rest.
- 2026-12-27, hania-arch, `bfb2f5f291`: the type check failed with one error, in `tool/shell.ts`: since `65823de856` the two results of `bash` had metadata that fit no common type. `f54414e2d8` declares it. Five tests failed there because the queue had stopped the run for memory while they ran.
- 2026-12-27, GitHub runners (Linux), [`f54414e2d8`](https://github.com/Nowaker/opencode/actions/runs/52040832535): types clean, 10,452 pass, and the 53 failures are those of the baseline. The five tests pass.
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
- 2026-12-26 [`ses_d61397930ffeCRDTK1d1Eim3W8`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d61397930ffeCRDTK1d1Eim3W8) - bash's own timeout and a stalled stream after a limit (`97ec45c2ab`, `22a073f679`), after the first review `65823de856`, `62a633bb03`, after the second `b8db0199a8`, and after the third `436618c6f4`. A follow-up keeps finished results (`ae548feca6`).
- 2026-12-26 [`ses_d4c0733a9ffeX8w47sxaISMSgF`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d4c0733a9ffeX8w47sxaISMSgF) - the watch after any call that ended (`8e641ea010`), and stopped calls (`2fc17eb671`).
- 2026-12-27 [`ses_d4c0733a9ffeX8w47sxaISMSgF`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d4c0733a9ffeX8w47sxaISMSgF) - after the review by `ses_d63d4bd4cffe`: results in the closing write (`32053f65e8`), calls the provider ran (`efeb32041a`), handling is not silence (`a1592b8b43`), and after the reading by `ses_d6467fdc0ffe` the compaction's next request (`73ea37ed33`). After the second review, the hook's place in the owner (`9d5d221155`) and results that arrive while the step closes (`adf0e9bf51`).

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
