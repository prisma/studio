---
"@prisma/studio-core": patch
---

Stop the insert row from storing placeholder values instead of database defaults (PRS-1370): untouched columns are now omitted from the `INSERT` so the database applies its own default, and the grid previews `(default value)` for those columns. Clearing a cell on a column with a database default restores that default instead of storing `NULL` or an empty string (previously silent on SQLite, including in multi-row inserts). Columns that are NOT NULL without a database default are no longer pre-seeded with `''`, `0`, `false` or `{}`: they show `(required)` and saving without them surfaces the database's constraint error instead of storing an invented value.
