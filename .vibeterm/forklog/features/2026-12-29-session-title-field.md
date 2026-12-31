# A title for a new session, before its first prompt

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `new-session-title` (on `1ee2b793b9`)
- First local commit: `4bf02c21b3`
- Current local commit(s): `4bf02c21b3`, `1e59c37999`, `6b28c34c0b`, `88503d1734`, `392014015e`
- Upstream base when introduced: `006d837c50`
- Last checked against upstream: `006d837c50`

## Original request

> new session screen in tui (and our vibeterm equivalent), above the prompt window, should have a field for filling in session title, marked as optional. if filled in, opencode will not auto generate it. on the very right of that field, shows a provider/model for the generation (consistent with our display settings, eg nice or bare), with default showing to what it is resolved to. [...] also a button `generate now` that will fill the session title field. oc default false, vt: default yet.

`msg_2bf2d380c001ntb0r27Q3X85eH`, 2026-12-28.

## Release note

- The home screen can have an optional title field above the prompt (`home.session_title` in `tui.json`). It names the model that would write the title, lets you pick another, and **Generate now** writes a title before you send the prompt.

## Rationale and constraints

- `home.session_title`, off by default; Vibeterm turns it on.
- The engine says which model writes the title, by the code it runs after a first prompt, so the field cannot show another one. The same code generates a title without a session.
- A model picked in the field is for that one title. When the field stays empty it goes with the new session as `metadata.titleModel`, because another process may run the first prompt. **Make default** writes `agent.title.model`, not `small_model`, which has other uses.
- **Make default** writes nothing while a session of the same engine works: saving the global config disposes every instance, and with it the running turns.
- An error the provider sends as a stream event (native runtime) fails a title asked for with **Generate now**, but after a first prompt it still leaves the prompt's first line as the title.
- `ctrl+g` makes a model the default, not `ctrl+s`: Vibeterm stars the session with that key before OpenCode sees it.
- The prompt never gives up a row: the logo goes first, then the field, whose text is kept and still sent.
- The field's bar is `│`. Vibeterm finds the prompt on the screen by its `┃`.
- A loading screen or a plugin that sends a title, even an empty one, without a model means the configured model. Otherwise a model picked and unpicked before the hand-over would stay.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `4bf02c21b3` | 2026-12-29 | `GET /session-title/model`, `POST /session-title/generate`, `titleModel` on `POST /session`, `session.title.generate.v1` in `/global/health` | `packages/opencode/src/session/title-generation.ts`, used by `ensureTitle` in `session/prompt.ts` |
| `1e59c37999` | 2026-12-29 | the field, its model list, the instant screen, the startup draft and `api.prompt` | `packages/tui/src/component/prompt/session-title.tsx`; `sessionTitleFits` and `sessionTitleEnd` in `src/layout.ts`; `paintSessionTitle` in `src/instant/frame.ts` |
| `6b28c34c0b` | 2026-12-29 | docs | `packages/web/src/content/docs/tui.mdx`, "Session title" |
| `88503d1734` | 2026-12-30 | a provider error after the first prompt falls back to the prompt's first line | `strict` in `title-generation.ts` |
| `392014015e` | 2026-12-30 | Make default writes nothing while a session works; a session's prompt leaves the home title alone | `makeDefault` in `component/dialog-session-title-model.tsx`; `kept` in `component/prompt/session-title.tsx` |

## Verification

- `test/server/httpapi-session-title.test.ts` and `test/session/prompt-title.test.ts`: 14 pass. The full TUI suite: 2342 pass, 0 fail, before the last change to `restore()` and the `ctrl+g` key; `session-title.test.tsx` and `config.test.tsx` pass after it (40). `bun turbo typecheck`: 30 of 30 packages.
- Manual surface, from source in a throwaway tmux with Oh My OpenAgent: the instant screen and the home screen draw the field alike; Generate now wrote a title that stayed on the session; a picked model wrote the automatic title; Make default saved `agent.title.model`. A title and a model given on Vibeterm's loading screen arrived in the field and went with the session.

## Timeline

- 2026-12-29 [`ses_d3a8d391dffefbcYvk82yH0dEB`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_d3a8d391dffefbcYvk82yH0dEB) - introduce.

## Current maintenance notes

- Vibeterm draws the same rows itself (`vibeterm-opencode-client/prompt-draft-geometry.ts`, `loader-session-title-render.ts`) and takes the field as present when the binary contains `session.title.generate.v1`. Change the rows, the texts or the keys in both.
- After a change to the routes, regenerate `packages/sdk/openapi.json` and the JS SDK.
