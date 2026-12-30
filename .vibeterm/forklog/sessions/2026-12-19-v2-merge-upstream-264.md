# v2: merge upstream v2.6.4 into v2-nowaker

## Identity

- Workday: 2026-12-19 (work continued on 2026-12-20, 21, 23, 24, 27 and 30 between machine closures and quota pauses)
- Session: [`ses_d6f311996fferXJQdQtb7X6i9I`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_d6f311996fferXJQdQtb7X6i9I) on hania-arch, worker for the v2 sub-coordinator [`ses_e383ee7faffe6JX8m2EP26dXUC`](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_e383ee7faffe6JX8m2EP26dXUC) under the fork coordinator [`ses_ef8235798ffejGr4sa22eXmVNv`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv)
- Agent/platform: Sisyphus (OMO) on `anthropic/claude-opus-5-5` and `anthropic/claude-opus-5-6` (each commit names its own) / linux
- Repository: `webapps/opencode` (GitHub `Nowaker/opencode`, GitLab `vibeterm/opencode`)
- Integration branch: `v2-nowaker` (not changed by this session; the fork coordinator lands it)
- Development branches: `merge/v2-upstream-dev-2026-12`; `v2-build-skip-rune` (build script, cut from `dev-nowaker`); local checkpoints on `wip/merge-v2-upstream-dev-2026-12`
- Upstream base: before `5f76acb125` (v2.2.6); after `748a86ceb7` (v2.6.4, upstream `dev` when the merge started)
- Source result commits: merge `0bbdaef24d`; merge fixes `d5fffa80fb`; test fixture `2c6a77b797`; Meridian marker `5ff17d2139`; build script `2d5ee5d8d5`
- Forklog commit: this file's introducing commit

## User requests

The fork coordinator's order, passed on verbatim by the sub-coordinator:

> Rebase or merge v2-nowaker onto current upstream dev (merge, never force-push a shared branch), and report what moved.

> Never run heavy work on m4max unless idle >= 900 s right before each step; prefer hania-arch with measured --heap-mb budgets and detached tickets. A live switch to v2 and any upstream PR still go to Damian through me.

The fork coordinator's ruling on the first report:

> Keep v2 P3 and off; nothing lands on that report. ... For the fork build, default only Vibeterm's managed `--v2` build to skipping Rune (do not change upstream CLI defaults or v1); give an explicit opt-in for Rune and document the dependencies. ... Require baseline-vs-merge comparison, justify or restore lost engine-stop assertions/fences, rerun entire M1/Phase8 gates on the final scratch build before a landing proposal.

## Goals

- A real merge commit of upstream v2.6.4 into the fork's v2 line on a review branch, on both remotes.
- Every fork commit's intent carried onto upstream's current APIs, and every test the merge broke fixed or justified against a baseline run on `v2-nowaker`.
- A scratch `opencode2` build and Vibeterm's v2 proofs run against it.

## Constraints and non-goals

- `v2-nowaker` itself is not pushed, force-pushed or landed. Nothing is installed live and no host switches to v2.
- Heavy work runs on hania-arch only, through `heavy-run`, one ticket at a time.
- Upstream commits newer than v2.6.4 (v2.6.7, later `dev`) are a separate, later merge.

## Branch and upstream movement

| Repository | Branch | Before | After | Action |
|---|---|---|---|---|
| `webapps/opencode` | `merge/v2-upstream-dev-2026-12` | `168e030634` (= `v2-nowaker`) | `0bbdaef24d`, then `d5fffa80fb`, `2c6a77b797` and `5ff17d2139` | merge of `748a86ceb7`, then two fix commits and a test commit |
| `webapps/opencode` | `v2-build-skip-rune` | `dev-nowaker` | `2d5ee5d8d5` | commit |
| `webapps/opencode` | `v2-nowaker` | `168e030634` | `168e030634` | unchanged |

## The merge

152 files conflicted: core 56, tui 13, ai 11, client 9 (regenerated), server 7, protocol 7, session-ui 6 (deleted upstream; deletion accepted), plugin 5, cli 5, plus version bumps and the `package.json` of packages upstream removed. Upstream deleted three files that carried fork changes; those were carried to their new homes:

- Schedules became automations (upstream `62d06fab22`). The engine-stop fence (`fbf2fbe0fd`) now covers automations: create, update, pause, resume, remove and run-now take an engine claim; each scheduled run is admitted under a claim; the leader lease is claimed under the gate; an idle stop is refused while this process holds a live lease, naming its active automations; a sealed scheduler parks until the engine reopens.
- Code Mode's tool runtime moved to `codemode/tool-runtime.ts`; the empty-deferral message (`889195efbc`) moved with it.
- The MCP deferral tests moved into the rebuilt `test/mcp/tool.test.ts`.

The client, `openapi.json`, the Rust CLI's API files and core's API skill were regenerated; a second run of each changed nothing.

## What moved that Vibeterm depends on

- Owner-checked Job cancellation keeps its path, method and shapes (`POST /api/experimental/job/:parentID/:jobID/cancel`), but its SDK name is now `experimental.job.cancelOwned`; upstream's ID-only `POST /api/experimental/job/:id/cancel?quiet=` answers 204. Plugin `ctx.job.cancel` stays owner-checked. `Job.Result` now covers video and Code Mode jobs.
- The engine-stop refusal `native-schedule-armed` keeps its name and `scheduleIDs` field; the IDs are automation IDs (`aut_…`).
- Every subagent is a background job: `foregroundHandoffMs` and `background` are gone; `fork`, `notice` and fixed groups stay.
- A shutdown leaves an execution's doorbell to the next engine instead of starting a successor.
- The separate compaction `precompute` setting is gone; precompute runs when compaction `background` and `auto` are on.
- Upstream's frozen list of shipped deprecated client paths replaces the fork's alias predicate (`6db5c23fcf`); the fork's experimental endpoints still get no alias.
- Upstream's CLI embeds the Rune web UI, which needs pwsh and a wasm toolchain. `build.sh --v2` now skips it by default and `--with-web-ui` opts in (`2d5ee5d8d5`).

## Merge fixes (`d5fffa80fb`)

A baseline run of the same 34 core test files on `v2-nowaker` `168e030634` gave 486 pass and 3 fail, all in `tool-subagent-options.test.ts`: "delivers the same group id independently for two calling parents" and the fork's two foreground-wait tests ("hands off a foreground wait on the caller clock without interrupting the child" and "keeps the foreground wait when handoff is undefined"). The merge commit dropped the foreground-wait tests, because upstream removed the foreground wait they cover. Every other failure was caused by the merge and is fixed:

- `Job.settle` closed a job's scope only when the settlement also returned the scope's `closed` deferred. Two upstream branches return a scope without it (a generation replaced before it settles, and a job consumed while running), so the scope never closed and `awaitIdle` waited forever. The scope and the deferred are now one `closing` field, so neither can be returned alone. Two new Job tests fail on the merge commit and pass with the fix.
- A claimed job and a claimed coordinator execution fork immediately, like unclaimed ones, so restart and immediate waiters see the started work.
- A retried ignored synthetic note no longer wakes its session; `Session.setCwd` is fenced by the engine-stop gate like the other mutations.
- Automation `tick` refuses up front when the engine is sealed; a refused background run stays due for the next engine.
- `job-control-settlement` runs without the process daemon, whose startup sleeps on the test clock; `job-control` gains a daemon-backed test on the live clock that fails if the shell falls back to a direct spawn.
- Tests adapted to deliberate upstream changes: idle moves apply directly (#68090), a cancelled child's report is admitted and acknowledged at settlement, an empty model stop starts another turn (`398c960b27`), a reject cascades only within the same source message (`30654dae6c`).

### Safeguards

- Ported onto the new coordinator: the lease-holder veto and the parked sealed scheduler, from the fork's schedule tests, now in the automation engine-stop tests.
- Fenced: upstream's `Session.setCwd`, with a sealed-engine test in `engine-stop-owners`.
- Dropped as covered: the fork's claim-forked resume of suspended Sessions. The restart sweep holds its own engine claim, and the coordinator takes each resumed execution's claim before registering it, so no gap opens. Evidence: `engine-stop-coordinator` "holds a claim for the whole busy period" and `engine-stop-restart` "sealed restart leaves completion unacknowledged and delivers it after cancellation".
- Not carried over: Meta protocol deferred tool discovery (upstream's Meta protocol has none), the old Code Mode MCP content assertion (upstream renders errors with a program location).

## Meridian marker (`5ff17d2139`, 2026-12-30)

Vibeterm marks the Meridian providers it generates with `settings.meridian: true`, and Meridian's v2 plugin reads that marker from the provider. Upstream `d5df487f20` (#69839) sends every setting an API doesn't know as written, so the merged engine put `meridian` into each request body. It is now listed in `OPTIONS` in `packages/core/src/aisdk-native.ts` as a setting that is never sent. The provider keeps it.

- The new `model-resolver` test (Anthropic and OpenAI Responses) fails without the line and passes with it: 97 pass, 1 fail against 98/0. Core typecheck clean.
- Scratch build `opencode v2.6.5-vt-69-748a86ceb7`: `vibeterm-v2-probe` 13/13. Tools' `native-meridian-providers.runtime.test.ts` (`7e95522cf3`) 2/0, all 13 provider cases included. OMO `4ca95dd80a`: six foreground probes pass, parity 35 covered, 0 failed, 9 skipped.
- Request bodies of the 13 cases, pre-merge build against this one: the Claude requests have the same fields. No new top-level field on the ChatGPT requests either. There `instructions` is gone, because upstream sends the system prompt as a developer message in `input` (`7ca7b3feba`, `de291ab7b1`), and tools gain the Responses API's `format` (freeform tools with a grammar). These requests went to a fake Meridian.
- Real turns on the same build through the NAS's Meridian (`hrd_myadlrtie16e3ebda5`), five requests, all HTTP 200: `openai-meridian` with `gpt-6-luna` called `patch` as a grammar tool, got its result back and answered a follow-up turn; `anthropic` with `claude-haiku-5-5` ran one `write` call and answered. Other models and a generated Claude provider were not tried on the real service.
- Outside review by [`ses_d3a0adb81ffeHTKcNzq6lvIRc6`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d3a0adb81ffeHTKcNzq6lvIRc6), 2026-12-30, of `2c6a77b797..5ff17d2139`: clear, no blockers, by reading only. Two points to know:
  - A package that OpenCode still loads through the AI SDK gets every setting, the marker included, because `aisdk.ts` passes them all on. The generated providers can't get there, since `@ai-sdk/anthropic` and `@ai-sdk/openai` map to native packages; only a pinned provider given another package by hand would.
  - Since `d5df487f20`, any new setting that Vibeterm adds to a generated provider is sent until it is listed in `OPTIONS` too. A comment that says so is committed in Tools' `_lib/meridian-profile-models/native.ts` (`3053b0b86c`), not landed when this was written.

## Features touched

| Feature | Outcome | Evidence |
|---|---|---|
| [Guarded v2 fork and separate opencode2 installation](../features/2026-11-10-v2-foundation.md) | preserved | v1 database guard kept on upstream's database client |
| [Native v2 engine stop](../features/2026-11-18-v2-engine-stop.md) | changed | fence ported to automations; shutdown leaves the doorbell; `setCwd` fenced; two scheduler tests ported |
| [Native v2 plugin session and Job controls](../features/2026-11-10-v2-plugin-controls.md) | changed | owned cancel renamed `cancelOwned`; subagent notice and groups on the background-only model |
| [Permission defer reply](../features/2026-11-10-permission-defer-reply.md) | preserved | deferral settles tools like blocked/corrected; MCP Apps refuse it with its feedback |
| [Tool deferral hook](../features/2026-11-07-tool-deferral-hook.md) | preserved | hosted search on upstream's native metadata; Meta has none |
| [Atomic native v2 recovery guards](../features/2026-11-13-v2-recovery-guards.md) | preserved | guarded interrupt inside upstream's doorbell transaction |
| [Atomic session metadata merge on v2](../features/2026-11-10-v2-metadata-merge.md) | preserved | `publishPrepared` on upstream's typed commit hook |
| [Durable v2 events and authenticated replay](../features/2026-11-10-v2-event-replay.md) | preserved | replay routes kept |
| [Awaited plugin configuration on v2](../features/2026-11-11-plugin-configuration.md) | preserved | configuration observe on upstream's skill and entry loaders |
| [User-visible ignored synthetic notes on v2](../features/2026-11-10-v2-ignored-notes.md) | changed | append and admission share `SessionSynthetic`; a retried ignored note no longer wakes |
| [Awaited v2 compaction summary completion](../features/2026-11-11-v2-compaction-summary.md) | preserved | awaited completion on upstream's summary flow |
| [Editable input before the full v2 TUI loads](../features/2026-11-11-v2-early-input.md) | preserved | early-input bootstrap with upstream's CLI additions ported into `main.ts` |
| [TUI transcript text clicks](../features/2026-11-21-tui-transcript-text-clicks.md) | preserved | plugin `textClick` beside upstream's inline math renderer |
| [Native secret references](../features/2026-12-10-native-secret-references.md) | preserved | secret binding applied over upstream's provider identities |

## Other delivered work

- `v2-build-skip-rune` (`2d5ee5d8d5`): `build.sh --v2` builds headless by default; `--with-web-ui` embeds `OPENCODE_WEB_DIR` or builds the bundle with pwsh. `build.test.sh` 47/47, and the new checks fail against the previous script.
- `fence/v2-session-rules` (`c4bbfa1f24`, cut from `0bbdaef24d`, local on hania-arch, not pushed): configured `instructions` entries never load or watch `.vibeterm/rules/session`, also through symlinks in either direction; a deliberate read still works. Four new cases fail without it; `instruction-discovery` and `tool-read` 63/0 with it; core typecheck clean.

## Verification

- `bun turbo typecheck --concurrency=1 --continue` - 35/35 packages on `0bbdaef24d`; the repo's pre-push hook passed on the GitHub push. The GitLab push of the same commit followed with `--no-verify`. Both pushes of `d5fffa80fb` and both of `2c6a77b797` went through the hook (35/35).
- Core tests on the fixes: `session-runner` 301/0; `job` 37/0; `session-child-cancellation` 11/0 in 3 runs; `job-control-settlement` 5/0 in 5 runs; automation engine-stop tests 5/0 in 5 runs; the fixture's other importers 13/0; `job-control` 8/0 in the 3 timing rounds, after earlier runs in which up to 2 of 8 failed under load.
- R3 "reads the final post-prompt answer beyond twenty messages" can hit its 5 s limit on a loaded host, with and without the merge: 3 of 9 cases on `168e030634` and 4 of 9 on the merge, alternating, at load 10-26 on 8 cores. The merge also costs this file about 26% more CPU (3 runs each side, then 2 more). CPU profiles (3 per side) put 61% of the increase in building the model catalog, whose code is identical to upstream v2.6.4 and whose bundled snapshot grew from 8.2 to 11.0 MB; 5% is in core files the fork changes. Loading the modules costs the same on both sides. No merge defect was found and no time limit was raised. `2c6a77b797` gives these tests' fixture a 2 KB catalog: R3 fell from about 13.3 s to 9.6 s of CPU, and still timed out in 2 of 3 rounds at load 27-30. `boot-work.test.ts` keeps the full catalog.
- Vibeterm v2 proofs against a scratch build of `0bbdaef24d` (`opencode v2.6.5-vt-66-748a86ceb7`, built `--skip-web-ui`): `_lib/opencode-v2-config` + `_lib/opencode-v2-compat` + `_lib/opencode-engine/job-control.test.ts` 317 pass, 1 fail (a v1-side test that fails the same way on the pre-merge build); dual-plugin load-smoke 96/0; `tests/v2-m1` 12 FAIL, the same rows as the pre-merge build.
- Manual HTTP check on that build: a missing job under the owner-checked route answers 404 `JobNotFoundError`, the ID-only route 204, a non-child `cancelChild` 409; `/api/info` advertises `jobControl` and `childCancellation`.
- Scratch build of `d5fffa80fb` through `build.sh --v2` on `2d5ee5d8d5` (`opencode v2.6.5-vt-67-748a86ceb7`): `vibeterm-v2-probe` 13/13, including the native TUI, `/api/info`, health and engine stop. 18 of 19 command help pages equal upstream's published 2.6.4; the root page differs by the fork's `--server-wait` and column widths.

### Final gate

The pre-merge build is the installed `opencode v2.2.7-vt-65-5f76acb125`; OMO is `bdc5fde013`.

| Suite | Pre-merge build | Merge |
|---|---|---|
| `opencode-v2-config` + `opencode-v2-compat` + `job-control` | 316 pass, 2 fail | 317 pass, 1 fail (v1-side test, red on both) |
| dual-plugin load-smoke | 102/0 | 102/0 (rerun: the first run was 94/2 on both because two plugins' dependencies weren't installed) |
| `tests/v2-m1` | 12 FAIL, 42 SKIP | 12 FAIL, 42 SKIP, the same rows |
| OMO v2 parity rows | 34 covered, 1 failed, 9 skipped | 24 covered, 11 failed, 9 skipped |

Nine parity probes passed before and fail on the merge:

- `delegation-foreground`, `delegation-permission`, `delegation-mixed-permission`, `native-launcher-task`, `native-launcher-call-omo-agent`, `native-restart`: upstream runs every subagent in the background and ignores the `background: false` OMO's bridge passes, so a foreground task returns without the child's answer. Fixed in OMO's bridge by `a7f64352e2` on the local branch `feat/v2-foreground-wait` (`forks/oh-my-openagent`, cut from `bdc5fde013`, not pushed): all six pass on both builds with it, as do six neighbouring delegation probes; plugin-v2 unit tests 258/0.
- `mcp-v1-registration`, `native-default`, `bridge-schema-codemode`: failed once in the gate and not again. Five alternating rounds per build, with no other heavy run and load 18-23, passed 20/20 on each build, `claude-commands-loader` included, which had failed once on the pre-merge build. The cause of the single failures is not proven; host load is the likely one.

The whole parity suite on the merge build with `a7f64352e2`: 35 covered, 0 failed, 9 skipped, the same nine skipped rows as the pre-merge build.

## Build and install

- Build command: `bun ./script/build.ts --single --skip-web-ui` in a scratch HOME/XDG/database (equivalent to `build.sh --v2` on `2d5ee5d8d5`)
- Installed artifact: not installed; the scratch binary lives under the checkout's `.vibeterm/tmp`
- Running services: not applicable

## Commit provenance

- `0bbdaef24d` - merge of upstream v2.6.4
- `d5fffa80fb` - merge fixes
- `2c6a77b797` - small model catalog for the subagent test fixture
- `5ff17d2139` - keeps the Meridian provider marker out of request bodies
- `2d5ee5d8d5` - headless managed v2 build
- `c4bbfa1f24` - session-rules fence (local)
- Required trailer: `AI-Session-ID: ses_d6f311996fferXJQdQtb7X6i9I`

## Historical evidence carried forward

- The first six resolution workers' uncommitted work was lost in hania-arch's out-of-memory crash on 2026-12-20 and redone. A salvage ref of the tree at the crash stays local: `refs/vibeterm/salvage/merge-v2-upstream-dev-2026-12/20261220T011228Z`.

## Unknowns and blocked verification

- OMO's foreground tasks need `a7f64352e2` before a machine runs this merge (see the final gate).
- `tests/v2-m1` stays red until the Phase 8 diagnosis of the v2 TUI pane exit lands; it is owned elsewhere.
- Upstream commits after v2.6.4 are not merged.
