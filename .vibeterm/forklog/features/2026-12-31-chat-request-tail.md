# A plugin can add a reminder to one chat request after tool results

The `experimental.chat.request.tail` plugin hook observes each ordinary chat attempt, including the first request before any tool calls. Its input identifies the session, optionally its parent, the actual attempt agent and model, and the user turn. When the converted request ends in results for a preceding assistant wave in the same turn, it also identifies that message, counts the finished calls represented on the wire, and says whether it included public text. No message or part payload is exposed.

The engine accepts one nonblank `output.text` of at most 1,024 UTF-16 code units before trimming. It adds `[vibeterm]` if absent and appends a separate user-role item, never an assistant prefill. Output is ignored without a qualifying wave; the hook is not called on the final prefill step or on title, small-model, or compaction requests. An alternate attempt runs the hook again with its own route; it does not inherit the source's output. Each invocation has a 40 ms total wait budget. Callback errors and late results are ignored; synchronous JavaScript cannot be preempted, but its over-budget output is also ignored.

The SDK declaration lives in `packages/plugin/src/index.ts`. The append in `packages/opencode/src/session/prompt.ts` occurs after the source-history comparison and provider projections. It never modifies message storage or the converted prefix. The HTTP provider fixture exercises the existing OpenAI quota-refusal continuation and Anthropic replay in `packages/opencode/test/session/auto-switch-v1-matrix.test.ts`.

- 2026-12-31: Added in the [request tail hook session](../sessions/2026-12-31-chat-request-tail.md).
