# Bind auto-switch to the managed Meridian data route

## Identity

- Workdays: 2026-12-15 incident diagnosis, 2026-12-17 source delivery (America/Chicago).
- Session: [`ses_d8347e434ffesf5jV41Xlrd6I3`](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d8347e434ffesf5jV41Xlrd6I3), on mini, for the [Meridian coordinator](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_fe8a27c6effe6KEx3TRNvOLgUo) and the [OpenCode and OMO coordinator](https://portal.vibeterm.m4max.ts.nowaker.net/session/ses_ef8235798ffejGr4sa22eXmVNv).
- Integration `dev-nowaker`, worktree `meridian-route-trust`, upstream v1 base `006d837c50` (`v1.19.5`). Source `6ef8896066` and `70670dfde3`; Tools `master` through `5ebcaf909`. Forklog: this file's introducing commit.

## Request and result

> Keep the management bases and explicit override precedence, exact endpoint/method/body/request-ID/redirect checks, and pin/agent fences. Design a narrow managed data-path trust contract for the canonical proxy, independent of arbitrary provider config, with actual configured path/provenance verified; no broad hostname allowlist or switching on arbitrary 429. Probe and dispatch the same alternate data path, accounting for a separate GPT instance if configured. Real isolated regression should include control URL != actual inference URL, canonical proxy route, no trust of unrelated .localhost names, accepted refusal, GPT replay and Opus return.

- On m4max, incident `inc_1797388111677_88` was served by mini. The owner built its trusted inference URL from the direct management address while the SDK used the loopback Caddy proxy's bare `/messages` endpoint. The exact match failed before the alternate was considered. Meridian's producer-side capacity attestation is separate.
- `meridian-endpoints.ts` pairs readiness and inference on the same exact per-provider SDK mount, with explicit overrides first. Tools authorizes only configured canonical proxy routes. Unrelated localhost names, a different SDK mount, and cleartext paths that cannot be shown to bypass ambient proxies do not qualify. Separate direct GPT instances keep their own probe and POST. Existing request-bound refusal, single-dispatch and pin/agent fences remain.
- `meridian-routing.ts`, `meridian-attribution.ts`, and `provider.ts` apply the same explicit Claude preservation preference on readiness and native inference independently of telemetry. The return rechecks the preference revision at dispatch. Tools proxy leg eligibility for ordinary Claude readiness now agrees with inference under the same health observation.
- `6ef8896066` is a refactor ahead of `70670dfde3`: `setPreservation` and `directCleartext` in `packages/opencode/src/provider/meridian-attribution.ts` are exported so routing can apply the same header and cleartext rules. It changes no behavior.

## Verification and rollout

- Initial real-TUI baseline failed on missing canonical opt-in and request ID; a later rejected candidate sent `off` on readiness and omitted it on POST. Corrected real v1 TUI: 4 passed / 0 failed, 80 assertions (shared proxy, split GPT, wrong localhost, preservation with telemetry off). Scratch binary SHA-256 `18d8af7d3cff26904af01e727ab2c7dc9cd63db8ea73677d303b8735d4cd9d6c`; tracked builder's v1 migration guard passed with npm v1 `1.19.6` and v2 `2.6.3`. No production installation from that build.
- After rebase: engine routing, attribution, processor and v1 matrix 117 passed / 0 failed, package typecheck passed. Tools owner/config 34 passed, full proxy 59 passed, model-family TUI 9 passed; post-rebase owner + proxy 85 passed and scoped typecheck clean. Full Tools root typecheck timed out in the memory queue before compiling. An existing model-picker timeout reproduced on the unchanged baseline; its original test remains in place.
- [Independent reviewer](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d79c4e7f4ffe8wgb3IN7ZakWmT) approved the corrected source, which was fast-forwarded to GitLab and GitHub. No live settings, binary, session, or service was changed. Fleet pickup needs both repositories and real Meridian receipt and capacity checks.

## Feature links

- [Meridian refusal parking and exact cross-provider recovery](../features/2026-11-16-park-no-routable-account.md)
