---
"@prisma/studio-core": patch
---

Open a new SQL tab with an empty editor and the `Write SQL...` placeholder. It used to open prefilled with the incomplete `select * from `, so the linter marked a syntax error before you had typed anything. This applies to PostgreSQL, MySQL and SQLite. A saved SQL draft from an earlier visit still opens as before.
