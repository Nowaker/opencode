# Open idea: reuse a verified snapshot baseline

**Status: open, P3 behind load-time work. No implementation.**

The previous step's end tree is a candidate for the next start tree, not proof that the worktree still matches it. If a person, another tab, a child session, or a background command writes before the next step starts, capture a fresh start tree. The gap edit then belongs to the new baseline, and Undo of the next step must preserve its exact bytes. Unconditional reuse would count the gap edit as part of that step and could overwrite it on Undo.

Try a worktree-wide watcher with a cookie barrier, as used by Watchman and Git's fsmonitor daemon. Arm observation before the end capture, write a uniquely named cookie in the watched tree, and wait for its own event before trusting that earlier events have been delivered. Verify the ordering on macOS and Linux rather than assuming it. Coverage must include file writes, creates, renames and deletes, plus changes to Git ignore and configuration inputs that affect snapshot membership. A cookie only establishes ordering within streams that can actually observe those inputs. Check the handoff from the barrier to step start so a racing writer cannot slip through.

Keep a fresh Git capture when there was activity or the proof is missing: watcher startup or restart, overflow, excluded or unsupported paths, a changed worktree or root, or external writers outside observation. A read-only tool or silence from an asynchronous watcher does not prove that the worktree is unchanged. The cookie must not enter the snapshot or mask other changes.

Before proposing code, use gated writers to test edits before the cookie and while the barrier closes, with separate processes and tabs. Include overflow and watcher restart. Compare effective start and end trees and exact Undo/Redo contents against the current fresh path, then measure the exec and CPU savings.
