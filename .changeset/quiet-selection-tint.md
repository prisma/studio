---
"@prisma/studio-core": patch
---

Show selection in the data grid as a quiet cyan tint instead of a grey band. Selected rows and selected cell ranges now share the same light tint of the accent colour in light and dark mode, and the row under the pointer gets a fainter neutral grey than before, so a passing hover never looks stronger than a selection. Selected cells previously used a grey fill of their own.
