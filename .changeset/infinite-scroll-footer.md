---
"@prisma/studio-core": patch
---

With infinite scroll on, the table footer no longer shows page controls. It used to keep the page arrows, the page number with "of N", and the rows-per-page menu, all disabled, even after every row had loaded. Now it shows only the infinite scroll switch and the row count, and the page controls come back when infinite scroll is turned off. The switch now sits before the page controls, so it stays in place when you toggle it.
