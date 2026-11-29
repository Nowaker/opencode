# `@opencode/plugin`

Authoring interfaces and runtime loader support for OpenCode V2 plugins:

- `@opencode/plugin` — [Promise plugin API](./src/README.md)
- `@opencode/plugin/effect` — [Effect plugin API](./src/effect/README.md)
- `@opencode/plugin/rpc` — portable RPC contract definitions
- `@opencode/plugin/tui` — terminal UI plugin API

## TUI composer observation

`ctx.ui.composer` optionally exposes the selected, mounted final native composer. `current()` is reactive in Solid and `subscribe(listener)` synchronously emits current state, then changes. Its returned disposer is idempotent; component cleanup, plugin deactivation and TUI teardown end subscriptions. The API only observes input.

`ComposerObservation` is either `{ status: "ready", kind: "final", sessionID, draft }` or `{ status: "unavailable", reason }`. A ready `sessionID: null` means the final Home composer. Reasons are `unsupported` (an older host lacks the domain), `not-selected` (the route has no composer), `not-mounted` (the selected final composer is absent or still adopting startup input) and `disposed` (the API's lifetime ended). The early startup editor and focused form/question inputs never replace the selected final composer.

`ComposerDraft` retains exact `text`, optional native `files` (including local `path`), `agents`, `skills`, `pasted`, `mode`, `caret` and directional `selection: { anchor, focus }`. Snapshots are detached and deeply readonly. Caret, selection, mention and pasted-source ranges use native edit-buffer display offsets: cells measured with the renderer's width method, tab width and control notation, plus one per line break. These are not UTF-16 indices or UTF-8 byte offsets; wide graphemes, tabs and controls may span several cells. A collapsed selection has `anchor === focus === caret`.

```ts
import type { ComposerObservation } from "@opencode/plugin/tui"

const observation: ComposerObservation = ctx.ui.composer?.current() ?? {
  status: "unavailable",
  reason: "unsupported",
}
```

## TUI admission guard

`ctx.ui.composer?.registerAdmissionGuard?.(guard)` lets a plugin refuse a duplicate prompt before it is sent. Both `composer` and the method are optional; older hosts lack them. One guard is active per TUI: a later registration replaces it, the returned disposer is idempotent and removes only its own registration, and plugin deactivation disposes it.

It guards plain prompts a person sends from the final composer with Enter or submit (steer or queue), including the prompt that creates a new session. Shell mode, slash commands, exit words and blank Enter are not guarded.

Every callback is synchronous and receives a frozen `ComposerAdmissionRequest`: `sessionID`, the exact `messageID` the prompt is sent under, `parts` in send order, `allowDuplicate`, and `newSession: true` when the host minted `sessionID` and creates the session only after `claim` allows. `parts` are an optional leading editor-context `{ type: "text", text, synthetic: true }`, the typed text with pastes expanded as sent, then `{ type: "file", url, filename?, mime? }` (`mime` only for `data:` URLs), `{ type: "agent", name }` and `{ type: "skill", id }`.

- `check` runs before the draft clears and before any request. `duplicate` opens a "Send this prompt again?" dialog focused on Cancel; "Send anyway" retries once with the same IDs and `allowDuplicate: true`, calling `claim` but not `check`, only while the composer still holds the same draft. `unavailable` shows an error toast and sends nothing.
- `claim` runs immediately before the prompt is handed to the transport (for a new session, before it is created). Anything but `allow` sends nothing and restores the draft.
- `release` follows an allowed `claim` only with definite evidence: `not_dispatched` when the prompt request never ran, `rejected` when the server answered it with a declared error. Transport errors and unknown outcomes keep the claim.

A guard that throws or returns anything but a verdict (a Promise included) counts as `unavailable`; a throwing `claim` is also released as `not_dispatched`.

## Packaging And Runtime `effect`

When the OpenCode CLI loads server or TUI plugins, it resolves imports of `effect`, exported `effect/*` subpaths, and `@opencode/plugin` entrypoints (including imports from dependencies inside a plugin's `node_modules`) to the host's runtime module instances so fibers, loggers, and `Schema` parsers share one copy.

- Declare `"effect": "^4.0.0"` as a `peerDependency` (and `devDependency` for local type-checking and testing) rather than a bundled runtime dependency.
- Do not bundle `effect` into published plugin files; if you build with a bundler, keep `effect` and `effect/*` external. Two copies of `effect` do not share fiber, logger, or `Schema` internals.
- Plugins and their `node_modules` dependencies always receive OpenCode's host `effect` instance. Use `effect` APIs and module paths compatible with the OpenCode release you target; dependencies built on another `effect` major (such as Effect 3) are not supported.
- Only public `effect` subpaths are provided. A plugin that imports one of Effect's private `internal` modules fails to load with an error naming the path.
- The compiled OpenCode binary does not include the Scalar and Swagger UI assets used by Effect's HTTP API docs pages; serving those pages from a plugin shows a notice instead.
