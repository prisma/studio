---
"@prisma/studio-core": patch
---

Shift+Tab in a cell editor now saves the edit and moves back to the previous editable cell, wrapping to the last editable cell of the row above, like a spreadsheet. Before, it moved forward to the next cell, the same as Tab (PRS-1383). On tables wider than the screen, Tab and Shift+Tab now also scroll the next editor into view when they wrap to the far end of a row; before, the editor opened off screen and the grid stopped responding to the keyboard.
