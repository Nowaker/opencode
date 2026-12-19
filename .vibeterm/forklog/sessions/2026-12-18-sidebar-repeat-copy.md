# Repeated drag-copy above the Todo heading

- Workday: 2026-12-18
- Integrating session: [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv)
- Source and PTY verification: [`ses_d7400396fffeMZ0ANN0xQ0clkK`](https://portal.vibeterm.m2pro.ts.nowaker.net/session/ses_d7400396fffeMZ0ANN0xQ0clkK)
- User report: [qst_289ae97db001KnutgmvH3noS5J](https://portal.vibeterm.m4max.ts.nowaker.net/question/qst_289ae97db001KnutgmvH3noS5J), blank sidebar row after the session ID and before `▼ Todo`, selecting every other attempt.
- Feature: [TUI copy fidelity and drag from any cell](../features/2026-12-17-tui-copy-fidelity.md)

## Change

A one-column slip on the starting row can stay below the selection threshold. The renderer used to capture the pointer during that pending gesture. Once the gesture became a selection, its release skipped ordinary capture cleanup. The stale capture consumed the next press; that gesture's ordinary release cleared it and let the following attempt work. Deferring capture only while selection is pending removes the conflict without changing motion dispatch. Header reorder and scrollbar/slider drags still claim their presses.

- OpenCode review candidate `90aee825f9db87d6d32630a4db690e9d9ffbf1dc`; identical reviewed tree for integration as `85860c91913e1a14c45938c4023d3b6863a612ed`, on `78f469c05c`. Both Bun and Node chunks of the local OpenTUI 0.4.5 patch contain the guard.
- OpenTUI source candidate `f7dfa0d02f14966b8f43f105c80f1bed6f00eda7`, on `copy-blank-rows` at `67110629`. OpenCode does not depend on merging the OpenTUI source branch. No upstream PR was opened.
- Both exact source tips accepted with follow-ups by [`ses_d73e2f178ffe6iGX2JDiJbUdpp`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d73e2f178ffe6iGX2JDiJbUdpp). Follow-ups: assert no clipboard write during motion; test a release crossing the threshold without a final motion and count all renderer completion events.

## Verification

- Isolated m2pro PTY, 140x34, with private fake clipboard and recorded OSC 52. Four identical press/slip/drag/release gestures gave copy counts `[1, 0, 1, 0]` on installed `1.19.5-vt-878-006d837c50` and `[1, 1, 1, 1]` on candidate source. Each fixed copy was exactly `▼ Todo` followed by `[ ] First repeat item ends here`. The clipboard channels agreed. Straight-down gestures gave four writes on both builds.
- Worker tests: OpenCode 43 passed across targeted suites, package typecheck and formatting clean; OpenTUI 39 passed and package typecheck clean, using a scratch ABI-compatible dylib. Direct Bun and Node probes reproduced alternating baseline and four successful copies on the changed chunks. The controls covered header reordering and folding, blank clicks, transcript/margin/dialog copy, and focus cancellation.
- Integrator: `bun install --frozen-lockfile` passed; `bun test test/routes/session/sidebar-copy-selection.test.tsx test/routes/session/copy-selection.test.tsx` in `packages/tui` passed 21 tests and 100 assertions on the identical landing tree.
- Production build/install and four-gesture verification on the built binary are separate release checks. The source PTY run did not touch live tabs, the user's clipboard, or the held Questions draft.
