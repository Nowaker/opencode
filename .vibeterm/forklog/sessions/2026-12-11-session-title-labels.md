# Generated session titles without a leading label

## Identity

- Workday: 2026-12-11
- Session: `ses_d9a924d9bffea1T38amS7HeZHb`, spawned from Portal session `ses_d9a9d719fffeOrF1ANFTNgbdj9`
- Agent/platform: `Sisyphus` (anthropic/claude-opus-5-5) / `darwin` (the-destroyer-sawyer)
- Repository: `~/projects/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `title-label-cleanup`
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`)
- Source result commit(s): `e45de5ba816`
- Forklog commit: this file's introducing commit

## User requests

> We should never have a session named title like that. Title can be in the name if it relates, just dont have it start like Title

## Goals

- One cleanup for title model output, used by every title path, that removes a leading label and the bold or quotes left around the title.
- Existing sessions named with a leading label renamed through a supported path.

## Constraints and non-goals

- Portal (`~/projects/portal`) only displays the stored title and is unchanged.
- `opencode.db` was read with `sqlite3 -readonly` only; renames went through `vibeterm_rename_session`.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `~/projects/opencode` | `dev-nowaker` (GitHub and `gitlab.com:vibeterm/opencode`) | `eaed4302fd4` | `e45de5ba816` | fast-forward |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Generated session titles never start with a label](../features/2026-12-11-session-title-labels.md) | added: `e45de5ba816` | `title.test.ts`, `prompt-title.test.ts` |

## Other delivered work

- Renamed 12 sessions on this Mac: the 11 the request listed and `ses_dae65bcd5ffevqQm7DB1m1CRuU` (`Review MR 61 title: "..."`), whose label the same rule removes. Each new title is `SessionTitle.clean` of the old one.
- Left `ses_e7d06a1c4ffexC3I0yhPbD8jYa`, `ses_dbd18eb37ffen4QK0APHX2zJYY` and `ses_d9f631b33ffeirOtxvQK79HYbn` as they are: the rest of each is model narration with no clean title in it.

## Verification

- `bun run test test/session/title.test.ts test/session/prompt-title.test.ts test/session/title-generation.test.ts test/session/meridian-purpose.test.ts` (packages/opencode) - 47 pass, 0 fail.
- `bun typecheck` (packages/opencode) - exit 0; GitHub pre-push `bun turbo typecheck` - 30 of 30 tasks.
- `test/session/prompt.test.ts` fails the same way on the clean `eaed4302fd4` checkout and on the branch: `cancel finalizes interrupted bash tool output through normal truncation` and one loop test that times out at 30 s (a different one per run). Run in the same process after it, `prompt-title.test.ts`'s preset-title case waits on work those leave running; alone it passes.

## Build and install

- Build command: `NPM_CONFIG_REGISTRY=https://registry.npmjs.org/ bun install --frozen-lockfile --ignore-scripts && npm_config_registry=https://registry.npmjs.org/ BUN_CONFIG_REGISTRY=https://registry.npmjs.org/ .vibeterm/build.sh` in the primary checkout at `e45de5ba816`.
- Installed artifact: `1.19.5-vt-782-006d837c50`, `~/projects/opencode-build/bin/opencode`; previous binary archived as `opencode.prev-1797000294`. Retry-header cap applied for the build and reversed; v2 migration guard gate passed at 2026-12-11T14:44:42Z.
- Running services: none restarted; open tabs keep their binary until they restart.

## Commit provenance

- `e45de5ba816` - strip labels from generated session titles.
- Required trailer: `AI-Session-ID: ses_d9a924d9bffea1T38amS7HeZHb`

## Unknowns and blocked verification

- `vibeterm_worktree_land` hung for 20 minutes in `git-remote-https` against GitHub (no credential helper is configured); the push was stopped and redone with `gh auth git-credential`, as the ledger describes.
