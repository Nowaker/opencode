# Chat visibility: forklog draft

For integration into the [transcript filter feature record](../.vibeterm/forklog/features/2026-10-16-transcript-filter.md) on `dev-nowaker`. Authoring session: [Chat visibility TUI](https://portal.vibeterm.mini.ts.nowaker.net/session/ses_d6db07eecffe9VLlO6YshCb4kd). This draft does not record a landing, deployment, or install.

`/filter` and `leader f` open Chat visibility. It can compact individual transcript categories into expandable labels, choose how thinking appears, and cycle Tools between All, Important, and Compact without discarding the named tool and file-action choices. The quick controls use the existing blank row above the composer. The optional visibility key prefix does not reserve a key by default.

Changes last until the TUI exits unless explicitly saved through an available standalone v1 Vibeterm settings scope. The dialog reports success only after a matching save receipt. Old or absent peers leave local controls working, and the feature does not write legacy TUI preferences, alter stored history, change model input, or filter exports. Fleet saving is not deployed.

The mini verification used isolated xterm PTYs at 80×48 and 120×48 and throwaway histories. It exercised quick controls, existing and remapped shortcuts, machine and human provenance, and missing, old, and real v1 settings peers. The scoped save survived reopening, refusal did not change settings, and transcript payloads were unchanged. The integration record should cite the final review SHA and its checks when this draft is incorporated.
