---
"@prisma/studio-core": patch
---

Make selected rows easy to see in dark mode, in the table view and in SQL results. The selected-row tint was weaker than the hover tint, so a selected row looked darker than the row under the pointer and only 1.17:1 against unselected rows. Its contrast is now 1.51:1 against unselected rows and 1.18:1 against a hovered row, in line with light mode, which is unchanged.
