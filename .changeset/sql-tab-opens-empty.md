---
"@prisma/studio-core": patch
---

Open a new SQL tab with an empty editor and the `Write SQL...` placeholder. It used to open prefilled with the incomplete `select * from `, so the linter marked a syntax error before you had typed anything. Empty SQL is never sent to the linter, so this holds for PostgreSQL, MySQL and SQLite. Because the editor starts empty, Run SQL and `Cmd/Ctrl+Enter` do nothing until you type a query; before, they ran `select * from` and showed the database's syntax error. A saved SQL draft from an earlier visit still opens as before.
