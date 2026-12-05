---
"@prisma/studio-core": patch
---

Copying an empty or NULL cell now puts an empty value on the clipboard, like a spreadsheet. Before, the copy was skipped and the clipboard kept whatever was copied earlier, so the next paste silently used a stale value. This applies to Cmd/Ctrl+C on a cell or selected rows, the cell context menu, and the `copy as` menu. Selected rows whose cells are all empty now keep their own line in the copied text, so pasted values stay on the right rows.
