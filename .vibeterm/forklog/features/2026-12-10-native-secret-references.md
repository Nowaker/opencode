# Native `{secret:<name>}` references in config and auth.json

## Identity

- Status: active
- Integration branch: `dev-nowaker`; independent port on `v2-nowaker`
- Development branches: `native-secret-refs` (from `dev-nowaker` 46d13677a4), `native-secret-v2` (from `v2-nowaker` b7a7c12a30)
- Landed commits: `dev-nowaker` `6495f05683` (resolver), `e0233b4d8f` (v1 config), `f9598360fe` (auth.json keys), `17e647caac` (core runner); `v2-nowaker` `0c5425e0dd` (resolver), `b8f976d7d2` (native config), `168e030634` (legacy auth keys)
- Source sessions: [`ses_da26abefbffehfeYaTeRjWeigq`](https://portal.vibeterm.m2pro.ts.nowaker.net/session/ses_da26abefbffehfeYaTeRjWeigq) (owner), workers `ses_da24fb5fdffe0NIJ1H0Ehr9lBA`, `ses_da13649d9ffevTu7aix4vWwvUY`, `ses_da1361c25ffe6u5HWiCNUfBLBq`, `ses_da135f53dffenhLAOaWOeUBwIu`
- Upstream PR: none; fork-only (depends on Vibeterm's resolver)

## Request and rationale

Damian's 2026-12-09 decision (Phase 3 of config secrets): provider credentials in `opencode.json[c]`, `tui.json[c]` and `auth.json` are read from Vibeterm's native secret backend (macOS keychain, libsecret, systemd-creds, file fallback) instead of plaintext. `{file:...}` stays unchanged.

## Contract

- Resolver: `~/.local/bin/vibeterm-config-secret-resolve <name>` under the OS account home, no shell, stdin and stderr ignored, stdout at most 1 MiB of exact UTF-8. Exit 0 value, 3 not-found, 4 unavailable, 2/5 invalid; 10 s timeout, then SIGKILL and reap. Installed by opencode-tools `vibeterm-config-secrets resolver install` (opencode-tools 5694012).
- Names: `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`; a reference is the whole string value.
- Trust: only user-global config and operator-selected config (`OPENCODE_CONFIG`, `_DIR`, `_CONTENT`, `OPENCODE_TUI_CONFIG`) resolve. Project, well-known/remote, account/org and managed config refuse with a fixed reason and never call the resolver.
- Destination ownership: a lower-trust overlay that changes a provider's or MCP server's destination withholds only the `{secret:}`-sourced credential and logs the id, overlay file and key path, never a value. `enabled`/timeout-only overlays are not destination changes. Plain literal keys keep upstream behavior.
- `auth.json`: `{"type":"api","key":"{secret:<name>}"}` stays raw in storage and on every write; resolved only at the runtime loader, model discovery and SDK construction. OAuth records unchanged. Vibeterm provider sync copies the pointer text only; a receiver without the secret fails as not-found/unavailable and never sends the pointer.
- Inspection (`GET /config`, `GET /global/config`, `debug config`, `debug info`) shows references as written and never calls the resolver.
- Served-model discovery sends `options.apiKey ?? resolved auth key`.

## Seams

| Seam | Behavior |
|---|---|
| `core/config/secret.ts` | Bounded resolver, `SecretReferenceError{path,reason}` without value, name or output |
| `opencode/config/secret.ts`, `config.ts`, `tui.ts`, `variable.ts` | Marker provenance through merge, allowlisted slots, trusted-source gate, withholding plan, raw inspection view |
| `opencode/mcp/index.ts` | Values only at HTTP/SSE headers, child env, OAuth bootstrap; resolved values redacted from errors; `{secret:}` in `url` refused |
| `opencode/auth/index.ts`, `provider/provider.ts`, `session/llm/native-runtime.ts` | Raw auth storage, runtime-only resolution, per-provider failure, native runtime falls back to the AI SDK for references |
| `core/config.ts`, `core/session/runner/model.ts` | dev-nowaker core: raw `entries()`, resolution at request time |
| v2-nowaker `core/config.ts`, `config/secret-sites.ts`, `model-resolver.ts`, `integration.ts`, `config/plugin/mcp.ts` | Same contract for the native engine; legacy auth pointer resolved in `Integration.connection.resolve` |

## Known limitations

- SAP AI Core reads only `process.env.AICORE_SERVICE_KEY`; a reference there fails as unavailable instead of being written to the environment.
- An invalid reference, or one in an unsupported slot, fails the whole v1 config load; not-found/unavailable stay local to that value.
- Not proposed upstream: withholding plain keys on destination overlays would change upstream project workflows and needs its own proposal.

## Verification

- hania-arch, real dependencies: core resolver 25/0; v1 auth/provider/native runtime 28/0; v1 config/TUI 157/0 and `tui.test.ts` alone 36/0 (two timeouts in a loaded concurrent run passed alone in 4.4 s); MCP redaction and headers 5/0; dev-nowaker core 37/0; v2 core 75/0; v2 cli 19/0.
- Typechecks: v1 `packages/opencode` and `packages/core`, v2 `packages/core` and `packages/cli` clean. `packages/client` `bun run generate`: no diff. Legacy SDK regeneration adds only the auth `key` description.
- `.vibeterm/build.sh --v2` into a scratch prefix: v2 runtime probes 13/0, `opencode v2.2.7-vt-62-5f76acb125`.
- `.vibeterm/build.sh` (v1) into a scratch prefix: retry-header cap applied, `vibeterm-v2-guard gate` passed (every v2 release on every poison exited 1, named the poison, dump unchanged).

## Timeline

- 2026-12-19 [v2.6.4 merge](../sessions/2026-12-19-v2-merge-upstream-264.md) - applies secret bindings over upstream's provider identities on v2.
