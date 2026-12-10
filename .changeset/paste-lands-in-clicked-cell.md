---
"@prisma/studio-core": patch
---

Pasting after clicking another cell now goes into that cell, not into the range you had selected before. A plain click outside a range clears it as the mouse button goes down, and with no range selected a paste goes into the focused cell, provided the grid has keyboard focus and the cell can be written to (PRS-1263).
