# ESC counts while a turn is still on its way

## Identity

- Workday: 2026-12-30
- Session: `ses_d922831f2ffe4BWvYBNEomy1aK`
- Agent/platform: Sisyphus - ultraworker / macOS (m1pro)
- Repository: `~/projects/webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `early-stop-counts`, on `de8c800ac8`
- Upstream base: `v1.19.6`
- Source result commit(s): the commit that introduces this file
- Forklog commit: this file's introducing commit

## User requests

`ses_d63d4bd4cffe1wuhnRs1HsBQAu`, 2026-12-30:

> STOP PRESSED TOO EARLY (right after an unpause, or right after ! COMMAND): yes, please build it, for the version after Saturday, on a branch of its own by Fri Jan 8 18:00Z. A stop pressed while the turn is on its way must count, once, and must not stop a turn that starts later. Agree with ses_d6dd076b5ffe first: hold-early-enter and hold-moves-with-text change the same file, prompt/index.tsx.

`ses_d6dd076b5ffeeAyAwaXUKx2Iwk` agreed, and found no collision with its two branches.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [ESC counts while a turn is still on its way](../features/2026-12-30-early-stop.md) | introduced | `packages/tui/test/component/prompt-early-stop.test.tsx` |

## Verification

- `prompt-early-stop.test.tsx`: 18 pass. Before the change, the cases where a Stop must count failed, and those where it must not hit a later turn passed.
- Real terminal on m1pro, scratch home, scripted model, two Escapes 0.15 s apart. `9d5eb6ba8c` as built: 0.03 s after `/unpause` the turn ran on; three of five `!` commands ran to their end. This branch from source, two runs: every turn and every `!` command stopped, at 0.03, 0.1 and 0.3 s after `/unpause` and 0.02 to 0.3 s after `!`, and the turn after each ran on.
- An outside review by `ses_d36cf4bc2ffeyQ3IYYbdXr2n1K` found no blocker and six points. All six are in; the five new cases for them failed before, and the one for the 5 seconds fails without that repair.
- A first version passed its tests and still lost Escapes in that terminal. The log of the keys showed why: the unpause was answered long before the busy status, and the 5 seconds of an older Escape set the count back.

## Build and install

- Build command: not run
- Installed artifact: not installed

## Unknowns and blocked verification

- Subagents, by reading and one trial: in a real Vibeterm tab on `9d5eb6ba8c` two background subagents of Oh My OpenAgent's `task` tool ran on after an ESC. Subagents of OpenCode's own `task` tool were not tried there; `run-state.test.ts` shows that a Stop ends them.
- No test covers the prompt that is gone when its kept Stop goes out.
- An ordinary prompt stopped right after its Enter was not looked at.
