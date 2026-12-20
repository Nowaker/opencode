# Find in chat: forklog draft

Authoring session: [Native chat Find and transcript highlights](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6d918924ffeSWG17rq1bSaUIh). This feature branch is based on the reviewed Chat Visibility landing `46bbca8503e42a7a8db2f09d3d4cf6189ed5baab`. It does not record a rollout or installation.

`ctrl+f` opens a dedicated Find field above the v1 terminal composer. Typing highlights occurrences without moving the live transcript. Find/Enter and Prev/Shift+Enter navigate; Escape clears Find, restores the composer, and preserves the draft. The shortcut is configurable as `session_find` and does not change the other surfaces' Ctrl+F bindings.

Matches identify a stable logical display leaf and UTF-16 range. Tool previews project matches only onto copied source slices. Markdown uses the pinned OpenTUI renderer's settled text and table-cell buffers; link/copy and syntax metadata remain on the original chunks. The active occurrence has its own style, and it can reveal one folded row without changing saved or manual visibility. Draft text, concealed/redacted content, attached file contents, and native diff widgets are outside the search scope.

Search starts with loaded chat. **Older** scans a bounded page through the existing read-only history endpoint without filling the live transcript or caching all history. Selecting an older result renders just the selected message through the normal transcript components. Partial coverage, caps, errors, and worker timeouts are not reported as a complete no-match search. The scratch build and isolated PTY checks do not touch the installed binary or live data.

Specialized tool labels use the same display strings in their rows and in loaded and older searches. This covers WebFetch URLs, WebSearch queries, and normalized Read, Grep, Glob, Write, and Edit paths. An unsupported displayed tool detail marks coverage partial without preventing other matching text on the same page from being found.
