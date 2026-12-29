# Oh My OpenAgent's version below OpenCode's in the side bar

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `omo-version-line` (on `6b432bee62`)
- First local commit: `acdda08556`
- Current local commit(s): `acdda08556`, `4b4992d487`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

> ```
> • OpenCode 1.19.5-vt-832-006d837c50
> ```
>
> below this we could also include OhMyOpenAgent 1.45-vt-777-anvnvdnfv for OMO version and build number. config switch, default off, for us on.

`msg_28264d913001t8oqkjkwJyhuTq`, 2026-12-17.

## Release note

- The side bar shows Oh My OpenAgent's version and build below OpenCode's.

## Rationale and constraints

- `sidebar.plugin_versions` lists plugins, so opencode does not have to know Oh My OpenAgent, and the name reads as it is written there. Empty by default; Vibeterm sets `["OhMyOpenAgent"]`.
- `5.1.90-vt-348-51654f5`: the version of package.json, the commits on top of its release, the release's commit. The release is the tag `v5.1.90` or, as the OMO checkouts have no tags, the commit "release: v5.1.90". Seven digits of the commit instead of OpenCode's ten: with ten the line is wider than the side bar.
- Only a plugin configured by its directory has a row. For one from npm the spec says what was asked for, not what is installed. A checkout that cannot be read has no row, and the startup screen draws none, because it cannot know.
- It is read from the checkout once per process, when the side bar first shows. OMO's `dist` carries no build number of its own, so a checkout moved without a new build shows the newer commit count.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `acdda08556` | 2026-12-28 | `sidebar.plugin_versions` | `findPlugin`, `pluginVersion` in `packages/tui/src/util/plugin-version.ts`; `PluginVersion` in `feature-plugins/sidebar/footer.tsx`|
| `4b4992d487` | 2026-12-28 | only plugins with a checkout on this machine, none on the startup screen | `checkout` in `plugin-version.ts` |

## Verification

- `packages/tui`: `test/util/plugin-version.test.ts` 2 pass, on a real git repository; `test/feature-plugins/sidebar-footer.test.tsx` and `test/instant` 71 pass; `bun typecheck` clean.
- Manual surface, from source on the NAS in a throwaway tmux at 160, 120 and 60 columns with the NAS's own OMO checkout: `• OhMyOpenAgent 5.1.90-vt-348-51654f5` on one line below OpenCode's version.

## Timeline

- 2026-12-28 [`ses_d43c188a8ffenV6GHXnJLYDvMh`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d43c188a8ffenV6GHXnJLYDvMh) - introduce.
