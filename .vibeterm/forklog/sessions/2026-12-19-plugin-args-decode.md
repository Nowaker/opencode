# Plugin tool args were never Zod-decoded

## Identity

- Workday: 2026-12-19
- Session: [`ses_d7046bb4effeSIdgY28SGOMxWs`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_d7046bb4effeSIdgY28SGOMxWs)
- Agent/platform: `Sisyphus` on `anthropic/claude-opus-5-5` / darwin (m4max)
- Repository: `webapps/opencode`
- Integration branch: `dev-nowaker`
- Development branch(es): `plugin-args-decode` (fork), `plugin-args-decode-v1` pushed as `Nowaker:plugin-args-decode` (upstream candidate)
- Upstream base: `006d837c50` (upstream `v1`, `v1.19.5`); upstream candidate on `f4e363c829` (`v1.19.6`)
- Source result commit(s): `d4507d5a37`
- Forklog commit: this file's introducing commit

## User requests

Fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv), quoting the Setup coordinator:

> opencode v1 never Zod-decodes plugin tool args. registry.ts fromPlugin wraps the plugin's args, and session/tools.ts:303 passes the raw model JSON to execute(), so z.coerce, defaults and transforms in a plugin's args schema never apply.

## Goals

- Plugin tool args pass through the tool's own Zod schema before `execute()`; a parse failure is the same tool error built-ins return.
- An upstream PR candidate if upstream `v1` has the same gap.

## Constraints and non-goals

- The JSON Schema shown to the model stays unchanged.
- The PR is prepared, not filed.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` (origin, nowaker-github) | `dev-nowaker` | `07f983c2ec` | `d4507d5a37` | fast-forward with one fix commit |
| `Nowaker/opencode` (GitHub) | `plugin-args-decode` | - | `73fc1c81f6` | new branch on `v1.19.6` |

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Plugin tool args are decoded through their Zod schema](../features/2026-12-19-plugin-tool-args-decode.md) | new | `test/tool/registry.test.ts` |

## Other delivered work

- Root cause: `fromPlugin` (`packages/opencode/src/tool/registry.ts`) built a `parameters` guard that nothing decoded through, because plugin tools bypass `Tool.wrap`, and called `def.execute(args, ...)` with the raw input. Upstream `v1.19.6` has the identical code.
- opencode-tools audit: no plugin tool args use `.default`, `.transform`, `coerce` or `preprocess`; no plugin tool reads undeclared keys; the only `tool.execute.before` and `tool.definition` hooks that add arguments target built-in `bash` (fleet `machine`) and MCP app tools, neither of which goes through `fromPlugin`. `answer_question` (`opencode-vibeterm-spawn-plugin/src/answer-question-tool.ts:106`) keeps its own `safeParse`; on this fork its schema failures now surface as the engine's invalid-arguments error, without its `answer_question.rejected` log line.
- Upstream PR candidate: [pr-queue/18](../pr-queue/18-plugin-args-decode.md). A GitHub search on 2026-12-19 found no open Nowaker PRs on `anomalyco/opencode`, so [00-open-slots](../pr-queue/00-open-slots.md) is stale.
- m4max's primary checkout had stale `node_modules` (`packages/ui` could not resolve `tailwindcss/theme.css`; `@opencode-ai/app` typecheck failed in the pre-push hook). `bun install --frozen-lockfile` there repaired it. build.sh's default install mode does not run `bun install`.

- Upstream PR queue, at the fork coordinator's request: every entry 01-18 reconciled against GitHub and upstream `v1` `c618499abc` / `dev` `a1616e79c4`. No Nowaker PR was open; #63062, #63063 (2026-12-10) and #63897 (2026-12-14) had been closed unmerged by upstream's automated cleanup (older than a month, fewer than 2 positive reactions). Filed in queue order the first entries that apply and pass upstream's linked-issue and template checks: [#73621](https://github.com/anomalyco/opencode/pull/73621) (entry 03), [#73622](https://github.com/anomalyco/opencode/pull/73622) (10), [#73623](https://github.com/anomalyco/opencode/pull/73623) (15), all 3/3 green. 03 and 10 were retested merged onto `v1` on hania-arch first. Full state: [00-open-slots](../pr-queue/00-open-slots.md).
- Queue preparation, second round (continued past midnight, same workday): every unfiled `v1` entry was reproduced on stock `v1` `c618499abc` with its own regression test (red on stock, green with the fix) - 04, 07, 12, 14, 16, 17, 18. 18 cites the existing [#49279](https://github.com/anomalyco/opencode/issues/49279) and was rebased onto `v1` as `2e2e8968f7` (both mirrors) so its PR carries no release files. The others got their PR body in upstream's template with `Fixes #ISSUE` and a drafted bug issue, to be opened only when the entry is next and a slot is free. v2 entries: 13 rebased onto `dev` as `4e04986612` and 02 ported as `d1b7fa7bc0` (both verified on mini, pushed with a lease to both mirrors); 01 cannot be rebased because upstream deleted `packages/session-ui`, handed to the v2 coordinator. An author reopen of #63897 was refused by GitHub's open-PR limit. Heavy runs moved from m4max to hania-arch and then mini at the coordinator's request.

## Verification

- `bun run test test/tool/registry.test.ts test/tool/tool-define.test.ts` (packages/opencode, rebased on `07f983c2ec`) - 24 pass. The new case fails before the fix.
- Upstream branch: `bun test test/tool/registry.test.ts` - 16 pass; the new case fails on unmodified `v1.19.6`. `bun typecheck` clean on both branches; pre-push `bun turbo typecheck` 30/30.
- Installed binary on m4max: `opencode debug agent build --tool decode` on a throwaway project's `.opencode/tools/decode.ts` turned `{"count":"42","tags":"a,b","extra":true}` into `{"count":42,"mode":"slow","tags":["a","b"]}`, and `{"count":"many"}` returned "The decode tool was called with invalid arguments: count: Invalid input: expected number, received NaN."

## Build and install

- Build command: `.vibeterm/build.sh` on each host; mini also with `OPENCODE_INSTALL=/Volumes/projects/nowaker/opencode-build/bin/opencode`.
- Installed artifact: `1.19.5-vt-892-006d837c50` on m4max, mini (both paths) and hania-arch.
- Running services: none restarted; existing tabs keep their binary until their own restart.

## Commit provenance

- `d4507d5a37` - decode plugin tool args through their Zod schema
- Required trailer: `AI-Session-ID: ses_d7046bb4effeSIdgY28SGOMxWs`

## Unknowns and blocked verification

- None.
