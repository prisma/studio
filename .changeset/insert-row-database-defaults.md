---
"@prisma/studio-core": patch
---

Let the database apply its own defaults when inserting rows. Untouched columns are left out of the INSERT instead of being saved as `""`, `0`, `false` or a 1970 date; the insert row shows `(default) <expression>` or `(required)`; an explicit empty string or NULL is stored as chosen; SQLite no longer writes NULL over defaults when new rows touch different columns; and on MySQL, saving several new rows is all or nothing.
