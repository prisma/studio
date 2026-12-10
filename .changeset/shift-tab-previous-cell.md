---
"@prisma/studio-core": patch
---

Shift+Tab in a cell editor now saves the edit and moves back to the previous editable cell, wrapping to the last editable cell of the row above, like a spreadsheet. Before, it moved forward to the next cell, the same as Tab (PRS-1383).
