---
"@prisma/studio-core": patch
---

Show SQLite columns' declared types (`datetime`, `varchar(255)`, `boolean`) in table headers instead of their storage affinity (`numeric`, `text`). When the affinity differs, it appears in a tooltip; untyped columns still show their affinity (`blob`).

In every dialect, the column name keeps priority over the type in narrow columns, and a cut-off type shows in full when you hover the column name or tab to it. Header tooltips (key, required, computed, auto-increment, type) can now be reached with the keyboard, and the icons have accessible names.
