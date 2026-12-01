---
"@prisma/studio-core": patch
---

Make cell editing and cell selection work like a spreadsheet. The first click on a cell now only focuses it; click it again, double-click, press Enter or F2, or start typing to edit (typing is ignored when the focused cell is off screen or focus just arrived from elsewhere). Escape now cancels an edit instead of staging the typed value. Shift-click selects a block of cells from the focused cell, Cmd/Ctrl+A selects every cell on the page, and Cmd/Ctrl+Shift+arrow extends a range to the edge of the loaded data. A paste that would change more than 20 cells asks for confirmation first.
