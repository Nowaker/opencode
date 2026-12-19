# 2026-12-18 Atomic native installer publication

- Session: [`ses_d744a0cc0ffemEMRnekBFlJcnU`](https://portal.vibeterm.m1pro.ts.nowaker.net/session/ses_d744a0cc0ffemEMRnekBFlJcnU); parent: [`ses_d922831f2ffe4BWvYBNEomy1aK`](https://portal.vibeterm.m1pro.ts.nowaker.net/session/ses_d922831f2ffe4BWvYBNEomy1aK).
- Integration: `dev-nowaker`; worktree: `native-install-atomic`; signed fork base: `3d9fac879fb209cca8c47ba41dd578a30bc8cdd5`. Signing and publication belong to the parent.

> The native destination race in the recipient install path (two installers, or an installer racing a running binary, must never leave a half-written or mixed binary). Use a red test first, then the fix.

Native v1 and `--v2` now take the nonblocking per-destination `flock` used by the Tools artifact installer. The wrapper checks the private same-filesystem copy with the existing v1 or v2 gates and version command, then rechecks its file stamp and digest. It syncs the candidate, hard-links the original to an exclusive `.prev*-<epoch>` name without moving it, and atomically replaces the live name. A first install instead creates the name with a non-clobbering hard link. The wrapper does not attempt a second swap when durability is unknown after publication. Build-only scratch and version-stamp generation are unchanged.

The parent’s hania-arch red run passed the prior fixture groups, then read `#!/usr/b` at the live path during a paused copy while a second checkout successfully installed over that same path. The wrapper fixtures use fake builds and guards but real files, running executables and kernel locks. No real compiler, registry access, live install, settings change or service restart is part of this work.

Native installs refuse a symlink at the `INSTALL` leaf rather than following or replacing it; symlinked parent directories still resolve to the same destination lock.
