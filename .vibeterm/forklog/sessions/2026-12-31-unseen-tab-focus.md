# A tab opened in the background knows that nobody sees it

## Identity

- Workday: 2026-12-31
- Session: `ses_d46542e44ffeupIX245lKbx60B`
- Agent/platform: Sisyphus - ultraworker / macOS (m2pro)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `unseen-tab-focus`, on `14e0bfb7b7`
- Upstream base: `v1.19.6`
- Source result commit(s): `81b89a843e`, `b64f145406`
- Forklog commit: `0a4cc87054` on `unseen-tab-focus`
- Replaced by the [replay of 2027-01-02](./2027-01-02-unseen-tab-focus.md); this record holds the measurement

## User requests

`ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2026-12-30:

> tell such a tab once at its start that it's hidden, test-first, on Thursday's last SHA (about 22:50Z), measured with your rig before and after. Make sure that it is told again when somebody opens it, and that a tab opened in front is never told so by mistake.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A tab opened in the background knows that nobody sees it](../features/2026-12-31-unseen-tab-focus.md) | introduced | `packages/tui/test/util/tmux-unseen-runtime.test.ts` |

## Verification

- `bun run typecheck` and `bun run test` in `packages/tui` at `b64f145406` on m2pro - clean; 2,288 pass, 2 skip, 0 fail.
- `tmux-unseen-runtime.test.ts` - 9 pass on tmux next-3.9 (Vibeterm's) and on 3.8a (Homebrew). Without the rule that an earlier focus report stands, the test of a tab opened during the question fails.
- The app run from source in a throwaway tmux - opened behind: hidden state about 5 s after the start, in view once opened, hidden again once left. Opened in front: never told.
- CPU of the OpenCode process for the same one-minute streaming turn, five rounds in alternating order on m2pro, one tab, build `1.19.6-vt-1799-f5019b302d`. "Without the fix" is the same build with a tmux question that fails. Medians, lowest and highest in brackets:

| Case | CPU | TUI thread | Frames | tmux CPU |
|---|---|---|---|---|
| left tab | 16.4 s [15.8, 16.6] | 4.0 s | 648 | 0.15 s |
| never opened, without the fix | 18.3 s [17.7, 19.2] | 6.0 s | 1,630 | 0.33 s |
| never opened, with the fix | 16.5 s [15.2, 16.7] | 3.9 s | 639 | 0.14 s |

- Within a round the fix saves 2.0 s [1.6, 4.1], and the tab costs as much as a left one: difference 0.0 s [-1.3, 0.9].
- Opening the tab takes 86 ms until its picture is current, 85 ms without the fix. The picture was complete all ten times. Memory does not change.
- Rig: [`vibeterm-api/bench/hidden-tui`](https://gitlab.com/Nowaker/opencode-tools/-/tree/research/tui-work-while-nobody-looks/vibeterm-api/bench/hidden-tui) in opencode-tools, branch `research/tui-work-while-nobody-looks`.

## Build and install

- Build command: `.vibeterm/build.sh --build-only`, staged in scratch for the measurement.
- Installed artifact: not installed.

## Unknowns and blocked verification

- Measured with one tab. What several such tabs save together is not measured.
- Linux: not run.
