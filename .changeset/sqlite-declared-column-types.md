---
"@prisma/studio-core": patch
---

Show SQLite columns' declared types (`datetime`, `varchar(255)`, `boolean`) in table headers instead of their storage affinity (`numeric`, `text`). When the affinity differs, it appears in a tooltip on the type; untyped columns still show their affinity (`blob`). PostgreSQL and MySQL headers are unchanged.
