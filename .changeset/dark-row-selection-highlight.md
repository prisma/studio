---
"@prisma/studio-core": patch
---

Make selected rows easy to see in dark mode, in the table view and in SQL results. The selected-row tint was weaker than the hover tint, so a selected row looked darker than the row under the pointer and only 1.17:1 against unselected rows. Its contrast is now 1.51:1 against unselected rows and 1.18:1 against a hovered row, in line with light mode, whose tint is unchanged. In both modes, a selected row's pinned cells (the row-selection tick and any pinned column) now keep the selected tint while the pointer is over the row, instead of switching to the hover tint. Hosts that set their own `--primary` can override the new `--studio-row-selected-background` token.
