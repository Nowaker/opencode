# Short directories, and a branch that opens on its forge

## Identity

- Status: active
- Integration branch: `dev-nowaker`
- Development branch(es): `short-paths` (on `6b432bee62`)
- First local commit: `0bfc243198`
- Current local commit(s): `0bfc243198`, `437d38b572`
- Upstream base when introduced: `f5019b302d`
- Last checked against upstream: `f5019b302d`

## Original request

> wherever a part of path can be represented as ~, it should.
>
> also, for everything that is inside vibeterm defined project roots, we skip the pre-path altogether, that applies to below the prompt, and the right sidebar.
>
> also, click on path below and on the sidebar should copy it to clipboard (+ show modal it was copied). click on branch - opens gitlab/gituhb on that branch.
>
> always configurable via tui conf of course

`msg_28260f9a2001tGWd0VtQfTl0y9`, 2026-12-17. Copying on a click already existed.

## Release note

- Directories below the prompt and in the side bar are short: `nowaker/opencode-tools` instead of the whole path. A click still copies the whole path.
- A click on the branch in the side bar or on the home screen opens it on GitLab or GitHub.

## Rationale and constraints

- `path_display.roots` is empty by default and Vibeterm fills it with its project roots, so opencode knows nothing of Vibeterm. A Mac's roots are symlinks and opencode works with the resolved directory, so Vibeterm passes both spellings.
- The home directory as `~` needs no switch: the side bar and the home screen always wrote it so, only the row under the prompt did not.
- The branch page comes from the server, which has the repository; the TUI may be attached from elsewhere. It is read on the click, since a branch gets pushed while the tab is open.
- A branch without a remote-tracking ref of its own name opens nothing and says so. The branch it follows can have another name, as a new worktree branch cut from `origin/dev-nowaker` does, and opening that one would mislead.
- An unknown host is taken for a self-hosted GitLab. An SSH host without a top-level domain (`work`, `github.com-work`) is taken for a name from the SSH config, which says nothing about the web address, so it has no page. That is a rule of thumb: an alias spelled like a host (`git.work`) is not recognised and opens that address.
- The page is always http(s) without a login, every part of the repository path is encoded, and it opens only when the checkout is still on the branch the label shows.
- The branch stays part of the one drawn text, and the click is placed by its column, so wrapping and the startup screen did not change.

## Changes

| Commit | Workday | Change | Stable seam |
|---|---|---|---|
| `0bfc243198` | 2026-12-28 | `GET /vcs/branch-page` | `BranchPage.find` in `packages/opencode/src/project/branch-page.ts`; `branchRemote` in `src/git/index.ts`; `Vcs.branchPage` |
| `437d38b572` | 2026-12-28 | `path_display.roots`, `path_display.open_branch` | `displayPath` in `packages/tui/src/runtime.tsx`; `branchClick` in `src/ui/branch-click.ts`; `pathRoots` in `src/instant/config.ts` |
| `e16da74d0b` | 2026-12-28 | no page for an SSH alias or another branch; the repository path is encoded | `BranchPage.find`, `VcsBranchPage.alias`, `noPage` in `src/ui/branch-click.ts` |
| `f0cdf97002` | 2026-12-28 | texts say that SSH aliases are recognised by a rule of thumb | `PUBLIC_NAME` in `branch-page.ts` |

## Verification

- `packages/opencode`: `test/project/vcs.test.ts` 20 pass. `packages/tui`: `test/ui/branch-click.test.ts` and `test/runtime.test.tsx` 6 pass; `test/instant` and `test/feature-plugins` 116 pass. `bun typecheck` clean in both.
- Manual surface, from source on the NAS in a throwaway tmux at 160, 120 and 60 columns: `nowaker/opencode-tools` under the prompt and `nowaker/opencode-tools:master` in the side bar; a click on the path put the whole path in the tmux clipboard; a click on `master` first said that origin has no page for it and, once the branch was on origin, opened `https://gitlab.com/Nowaker/opencode-tools/-/tree/master`.

## Timeline

- 2026-12-28 [`ses_d43c188a8ffenV6GHXnJLYDvMh`](https://portal.vibeterm.nas.ts.nowaker.net/session/ses_d43c188a8ffenV6GHXnJLYDvMh) - introduce.

## Current maintenance notes

- On a terminal of 120 columns or fewer the side bar covers the place where messages pop up, so "Copied" and "has no page" hide behind it. Older than this change.
- With `prompt.state_badge` on, the badge takes the place of the directory under an idle session's prompt.
