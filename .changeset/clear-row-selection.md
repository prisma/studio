---
"@prisma/studio-core": patch
---

Make row selection clear, accessible and spreadsheet-like. Selected rows show a quiet tick in the first column instead of relying on a faint tint. A click selects a row and a click on a ticked row unticks it; Shift-click selects the range of rows in between; Cmd/Ctrl-click adds or removes a single row; dragging selects a range, and Cmd/Ctrl-drag adds another block. From a focused cell, Shift+Space selects its row, Shift+Up/Down extends the selection, and Cmd/Ctrl+Shift+Up/Down extends it to the first or last loaded row. The header box shows when some rows are selected and clears them in one click. Screen readers hear each row's selection state and a status such as "3 rows selected". Selecting rows no longer remounts every cell in the grid. Selected cell ranges now use the same plain tint as rows, without a box around every cell.
