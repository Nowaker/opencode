# A prompt on an unresolvable model wedged the session

## Identity

- Workday: 2026-12-17
- Session: `ses_d7ab898f4ffePaJiSZtAMGo9GC`, spawned by `ses_d7aec4ad7ffewsxVnmbgwzG3cz` (opencode-tools inbox-dispatch-stall recovery)
- Agent/platform: Sisyphus on `anthropic/claude-opus-5-5` / darwin (the-destroyer-sawyer)
- Repository: `~/projects/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `skip-unresolvable-prompt`
- Upstream base: `006d837c50` (`v1.19.5`)
- Source result commit(s): `b6bcbdd251e`
- Forklog commit: this file's introducing commit

## User requests

Mark's choice (`qst_2851dfb420019lfUwIKiSd5H5e`, 2026-12-17T18:31Z): fix the two fork defects from this Mac instead of waiting for the desktop fork coordinator (`ses_ef8235798ffejGr4sa22eXmVNv`). The brief, for this fork:

> That prompt should fail visibly (an error the session shows) or be skipped, so the queue moves on to later prompts.

## Goals

- A queued prompt on a model that cannot resolve no longer blocks later prompts or survives a restart as a wedge.

## Constraints and non-goals

- Test first; never rebase or force-push `dev-nowaker`; push to GitHub and GitLab over SSH; build and install on this Mac only. desktop and m4max installs are left to the fork coordinator.
- No upstream PR without Mark's say-so.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `opencode` | `dev-nowaker` | `0976097edf3` | `b6bcbdd251e` + this record | fast-forward |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [A prompt whose model cannot resolve fails visibly](../features/2026-12-17-unresolvable-prompt-model.md) | new | two `prompt.test.ts` cases, failing at `0976097edf3`, passing at `b6bcbdd251e` |

## Other delivered work

- OMO fork: `fix(model-fallback): only fall back to a provider that serves the model`, the producer of these prompts.

## Verification

- See the feature record. Upstream `v1` at `c618499abc6` (`v1.19.6`) has no fix for this.

## Build and install

- `.vibeterm/build.sh` from the primary checkout after landing, with `npm_config_registry`/`BUN_CONFIG_REGISTRY=https://registry.npmjs.org/`; the installed version and the isolated real-TUI proof are recorded in opencode-tools `AI_TODO.md`, "Forks: a fallback prompt on an unserved model wedges a v1 session".
