# 13 - Keep a submit pressed while model catalogs load

Status: READY ONCE ITS ISSUE IS OPEN, NOT FILED. Damian approved queuing it on [2026-11-26 CST](https://portal.vibeterm.desktop.ts.nowaker.net/question/qst_1f17844ba001uVrVonrX41LQ9i). Rebased onto upstream `dev` and reverified on 2026-12-20 (below). No upstream issue describes this bug, so open the issue drafted below when this entry is next to file and a slot is free, then replace `#ISSUE` in the PR body with its number. Slot state: [00-open-slots](00-open-slots.md).

- 2026-12-20 rebase: only the fix commit was moved, off the `v2.2.7` release commit and onto upstream `dev` `c3a0e3dea1`, as [`4e04986612`](https://github.com/Nowaker/opencode/commit/4e04986612) on both mirrors (lease on the old `34c8882550`). Conflicts resolved: `prompt/index.tsx` keeps upstream's multiline Down binding beside the pending submit; `context/local.tsx` keeps upstream's model lookup and adds the explicit-choice signal; `test/fixture/app.ts` keeps upstream's theme defaults and binds the fixture to loopback.
- 2026-12-20 verification on mini, from `packages/tui`: `bun test test/prompt-catalog-enter.test.tsx` 1 pass, 0 fail; with the two source files reverted to upstream `dev` the same test fails ("Enter pressed while catalogs load admits the retained prompt once with the session selection": the admitted-prompt frame never appears). The prompt, footer, submit, lifecycle and command-selection suites (40 files, run in pairs) pass 344/0, and `bun run typecheck` passes.
- Issue search 2026-12-20 (`enter loading models prompt not sent`, `prompt submit ignored startup`, `enter does nothing while loading`): closest is [#61745](https://github.com/anomalyco/opencode/issues/61745), a feature request to buffer keystrokes typed before the prompt exists - a different case.

- Target: `anomalyco/opencode:dev`. Branch [`Nowaker:cold-submit-upstream`](https://github.com/Nowaker/opencode/tree/cold-submit-upstream), `4e04986612` on `dev` `c3a0e3dea1` (until 2026-12-20: `34c8882550` on tag `v2.2.7` `fedc6f208a`), on both fork mirrors. Not merged into `v2-nowaker`.
- Live target check 2026-11-19: `dev` at `88ca792e02` changed `packages/tui/src/component/prompt/index.tsx` since the tag (#63605, #63265, #63262, #63275); the commit applies onto it without conflicts (`git merge-tree --merge-base fedc6f208a github/dev 34c8882550`, clean). Tests have not been rerun on that base.
- Fork source: `24042aa0df` on `v2-nowaker` (cold-submit retention), which builds on fork-only composer pieces; this branch re-derives the fix on the tag's own submit path in two files.
- Owner: [`ses_e3832b1b0ffe6q98OeUzhgqhjQ`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e3832b1b0ffe6q98OeUzhgqhjQ), writer [`ses_e13dd719effeDdZZ2WKkYCPE2l`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e13dd719effeDdZZ2WKkYCPE2l), under [v2 coordinator `ses_e383ee7faffe6JX8m2EP26dXUC`](https://portal.vibeterm.desktop.ts.nowaker.net/session/ses_e383ee7faffe6JX8m2EP26dXUC).

## Upstream issue (open before filing; bug-report form)

Title: `tui: Enter pressed while the agent list or model catalog is still loading is silently dropped`

```markdown
### Description

If you type a prompt and press Enter while the TUI is still loading the agent list or the model catalog (a cold start, a slow network or a large provider list), nothing happens: the text stays in the composer, nothing is sent and nothing says why. After the catalogs finish loading, the prompt is still not sent; you have to notice and press Enter again.

Expected: the Enter is kept and the prompt is sent once, after the agent and model it will use are known, or the TUI says it is waiting.

### Plugins

None.

### OpenCode version

`dev` at c3a0e3dea1

### Steps to reproduce

1. Start the TUI with a slow connection to the provider catalogs (or a server that delays `/api/agent` and the model list).
2. Type a prompt and press Enter before the agent and model appear in the footer.
3. Nothing is sent, and nothing is sent after the catalogs load either.

### Operating System

Linux and macOS

### Terminal

Not terminal-specific.
```

## Title

`fix(tui): keep a submit pressed while model catalogs load`

## Upstream body

<!-- BEGIN PR BODY -->
### Issue for this PR

Fixes #ISSUE

### Type of change

- [x] Bug fix
- [ ] New feature
- [ ] Refactor / code improvement
- [ ] Documentation

### What does this PR do?

If you type a prompt and press Enter while the TUI is still loading the agent list or the model catalog (a cold start, a slow network or a large provider list), nothing happens: the text stays in the composer, nothing is sent, and nothing says why. You have to notice and press Enter again later.

With this change that Enter is kept. The composer holds it as one pending submit, shows "Waiting for model list..." in the footer, and sends it once everything it needs has loaded, through the normal submit path, after the agent and model it will use are on screen. Pressing Enter again while it waits does not send twice.

The pending submit is dropped, and your text stays in the composer, if you edit the text, pick another agent, model or variant, switch session or location, or the location fails to load (with an error toast). A failed send restores the text as before.

### How did you verify your code works?

New `packages/tui/test/prompt-catalog-enter.test.tsx` drives the real renderer against a loopback server whose catalogs are held until the test releases them, and counts the prompt requests the server receives:

- Before this change: Enter during the load leaves the text in the composer and sends nothing, and after release the prompt is still never sent (red).
- With this change: during the load nothing is sent yet; after release the composer clears and exactly one prompt request arrives (1 pass, 0 fail).

The existing TUI prompt, footer, session-submit, lifecycle and command-selection suites pass (40 files, 344 pass, 0 fail), and `bun run typecheck` in `packages/tui` passes.

### Visual

```svg
<svg xmlns="http://www.w3.org/2000/svg" width="240" height="72" viewBox="0 0 240 72" fill="none" stroke="currentColor">
  <style>
    .wait { animation: wait 4s infinite; opacity: .5 }
    .sent { animation: sent 4s infinite; opacity: 0 }
    .text { animation: text 4s infinite; opacity: .9 }
    @keyframes wait { 0%, 55% { opacity: .5 } 65%, 100% { opacity: 0 } }
    @keyframes sent { 0%, 60% { opacity: 0 } 70%, 100% { opacity: .9 } }
    @keyframes text { 0%, 60% { opacity: .9 } 70%, 100% { opacity: 0 } }
    @media (prefers-reduced-motion: reduce) { .wait, .text { animation: none; opacity: .9 } .sent { animation: none; opacity: 0 } }
  </style>
  <rect x="12" y="34" width="216" height="26" rx="4" opacity=".6"/>
  <rect class="text" x="22" y="43" width="110" height="8" rx="2" fill="currentColor" stroke="none"/>
  <text class="wait" x="22" y="26" font-family="monospace" font-size="10" fill="currentColor" stroke="none">Waiting for model list...</text>
  <rect class="sent" x="12" y="8" width="150" height="18" rx="4" fill="currentColor" stroke="none" opacity=".6"/>
</svg>
```

The prompt stays in the composer while the footer says it is waiting, then it is sent once and the composer clears.

### Checklist

- [x] I have tested my changes locally
- [x] I have not included unrelated changes in this PR

This PR is AI generated, but under direct supervision and on request of @Nowaker.
<!-- END PR BODY -->

## Evidence

- Red: baseline packet `w22/baseline-packet.json` (`54c54a2d`) on the unfixed tag with the same test bytes (`5b0aa682`, fixture `cbb60ca5`), run by W15 on desktop and accepted by the coordinator 2026-11-19T01:08Z: Enter pressed while the catalogs load leaves the intent in the composer and never admits it.
- Green: fix-port packet `w22/fix-packet.json` (`06bd9c8c`) on desktop: frozen install exit 0, `packages/tui` typecheck exit 0, the test 1/0, the 18 existing TUI suites 134/0, `bun turbo typecheck` 34/34. Read by the coordinator 2026-11-19T01:44Z.

## Before filing

Rebase the branch onto the live `dev`, rerun the new test and the 18 suites there, and update the numbers if they differ. Decide whether the upstream commit keeps its AI trailers: the forklog README says upstream commits stay free of them, while the last filed head (#63897, `d8087e0352`) kept them. Check that a slot is free.
