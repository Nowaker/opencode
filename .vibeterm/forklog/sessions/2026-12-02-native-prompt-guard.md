# Native v2 duplicate prompt guard audit

## Identity

- Workday: 2026-12-02
- Session: [`ses_dda483827ffeqc8elRkMlV1QG3`](https://portal.vibeterm.hania-arch.ts.nowaker.net/session/ses_dda483827ffeqc8elRkMlV1QG3)
- Platform: Linux (`hania-arch`)
- Repository: `vibeterm/opencode`; provenance branch: `dev-nowaker`; source branch: `v2-nowaker`
- Development branches: `native-prompt-guard`, private `native-prompt-review`, docs-only `v2-guard-forklog`
- Source parent: `bbbaf4ecdd83c2f25a1afe5a3f027480843a93a9`
- Landed source: [`040b850f7cba733b6fcbb047ede76ba8f12041ea`](https://gitlab.com/vibeterm/opencode/-/commit/040b850f7cba733b6fcbb047ede76ba8f12041ea), tree `1be960095c025c2049b10d966380e1267bca4ceb`
- Forklog commit: this file's introducing commit

## Scope and result

Document the exact native source commit and its existing verification on `dev-nowaker`, without building, starting a runtime, changing the source branch, or writing to an upstream PR. The [native composer feature](../features/2026-11-15-v2-composer.md#native-duplicate-prompt-admission) records the synchronous check/claim/release contract and why the confirmation preserves the draft and retries only the same operation.

## Verification

- The guarded Hania scratch build passed 13 native probes on production tree `f2b67ef9485f5caa40964b6c79fb16d573a73c05`. With Vibeterm Tools `6697173dc68871ae04cc6a08375749dd79cfe2d4`, the committed PTY test passed all 8 assertions: Cancel retained the draft and added no conversation call, and explicit confirmation added exactly one call and one matching user message and claim. Build/PTY log SHA-256: `f4f0c5799660b313f968e483be4c32c6050636e766b569b09ea531bcbf212161` / `8b79fe6a22ea897c5a7581140851e92a819f62767e6b086040b3d6baf533545b`.
- The test-amended private candidate `c3a17dc750abd0741761a4076f2cfcc2f94ad043` passed 7/7 lifecycle tests with the default Bun command and 18/18 related tests. The cold mount took 11.64s, within the explicit 20s test budget. The unmodified pre-push hook exited 0: lint and SDK docs reported zero errors, and Turbo completed 34/34 tasks (32 cache hits, fresh TUI and CLI checks). QA log SHA-256: `2f4035029f974568a0f36bb98015843b20a1716917252b82176f5ba9d69c59c3`.
- The audit compared that private candidate with landed `040b850f7c`: only the lifecycle test's parameterized title syntax and equivalent `20_000`/`20000` literal formatting differ. No product, assertion, or fixture differences were found. The earlier catalog width assertion failed identically on the untouched source parent; this record does not claim a clean full catalog suite or a new test run against the landed SHA.

## Build and install

No build, runtime test, live install, service restart, or upstream PR write was performed or verified in this docs-only audit. Prior scratch QA is not deployment evidence.
