---
"@prisma/studio-core": patch
---

Copying an empty or NULL cell now puts an empty value on the clipboard, like a spreadsheet. Before, Cmd/Ctrl+C on such a cell, on selected rows whose cells were all empty, or `copy as` csv of one empty cell was skipped, so the clipboard kept whatever was copied earlier and the next paste silently used a stale value. Copy still leaves the clipboard alone when there is nothing to copy: a selection whose rows are gone, or keyboard focus on another control such as a toolbar button, where the grid no longer copies its focused cell.
