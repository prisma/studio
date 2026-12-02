---
"@prisma/studio-core": patch
---

Make cell ranges follow the columns as they appear on screen when a column is pinned. Previously a pinned column kept its original position for selection, so Shift+arrow, dragging, Shift-click and Cmd/Ctrl+Shift+arrow could select the wrong columns, and copy and paste could use a different column order than the one shown.
