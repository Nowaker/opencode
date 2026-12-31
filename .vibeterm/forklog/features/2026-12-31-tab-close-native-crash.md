---
ai_authors:
  - session: ses_d63b75b4fffe55RYk6tGVpL6ds
    model: openai/gpt-6.2-sol
    variant: medium
    agent: Hephaestus - Deep Agent
    machine: nas
    tool: opencode (Vibeterm)
    role: "production evidence, reproduction and forklog"
    date: 2026-12-31
---

# Native crash after closing an OpenCode tab on macOS

## Decision

No OpenCode patch or Bun upgrade: the native fault still occurs, but the isolated runs did not reproduce it, and neither Dec 31 case showed loss of stored messages or session state. Unsent input cannot be reconstructed from the surviving evidence. Revisit when upstream moves to a Bun version containing the FSEvents shutdown change; repeat the 40 watcher-active scratch closes before rollout.

## Evidence

From Dec 17 through Dec 31 UTC, 19 of 20 retained OpenCode `.ips` reports on the four Macs show `SIGSEGV` at `CFRunLoopSourceSignal` with process exit underway: mini 12/13, m4max 3/3, m2pro 2/2, m1pro 2/2. This counts retained crash reports, not all crashes or all tab closes. The other retained report was `SIGILL` outside exit. The older archive also recorded four `@parcel/watcher` aborts, a separate signature. The GlitchTip `BunPanic` search found the m2pro Dec 31 event (issue 1351) and the unrelated Dec 26 SIGILL; it does not enumerate all native reports.

- **m2pro, Dec 31 04:12:36Z, `vt-1797`:** lifecycle `engine-bound` matches crash PID 61130, `mid_turn=0`. The latest submitted message and the completed tool call with its result remain in the transcript. The final assistant step was stored as `MessageAbortedError` (`dispose`, `exit`) at 04:12:36.640Z, before the process crash at 04:12:36.812Z; it had no stored output parts. The wrapper queued a relaunch, and the same session accepted later input. The saved screen is a recovery/crash frame, not a pre-close composer snapshot.
- **m4max, Dec 31 12:18:31Z, `vt-1797`:** lifecycle `engine-bound` matches crash PID 74950; the report UUID matches the installed binary. The last submitted prompt and its final `stop` reply were present, with the reply completed at 12:08:27Z. The idle tab was put away, with `mid_turn=0`, and the same unarchived session accepted later input. No crash-screen snapshot survives for this park.
- **Unsent input:** neither PID/session had a surviving native-draft record or a shared-draft revision around the exit. No evidence of lost input was found, but these are not pre-close records and do not prove the composers were empty.

## Reproduction and runtime candidate

On m2pro, isolated OpenCode `vt-1797` in a private tmux server with scratch HOME/XDG/DB: **0/30** ready idle tab closes and **0/40** ready closes with the project watcher enabled and concurrent worktree/`.git` writes. A separate Bun 1.4.5 worker/recursive `fs.watch` probe also completed **0/60** crashes: 20 raw exits, 20 worker terminations, and 20 terminations with a wait for worker close. No installed binary, live session, package pin, or code was changed.

Bun 1.4.5 can enqueue a watcher task and signal the CoreFoundation source/run loop while shutdown is releasing them. In the saved Bun 1.5.0 source, shutdown blocks re-scheduling before releasing those handles, which fits the observed stack. That is source evidence, not a reproduced root cause or a tested upgrade. The Bun change also restructures watcher stream management; an OpenCode upgrade would pick up the rest of that runtime version too.
