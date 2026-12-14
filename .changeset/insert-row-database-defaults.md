---
"@prisma/studio-core": patch
---

Let the database apply its own defaults when inserting rows. Untouched columns are left out of the INSERT instead of being saved as `""`, `0`, `false` or a 1970 date, and the insert row shows `(default) <expression>`, `NULL` or `(required)`. An explicit empty string or NULL ("Set to NULL or empty string" in the cell editor, also reachable with the down arrow) is stored as chosen, and clearing what you typed returns the cell to the default. SQLite no longer writes NULL over defaults when new rows touch different columns, and on MySQL, when one of several new rows is rejected, none of them is written (on connections that support transactions). With a custom SQLite executor that has no `executeTransaction`, a save of new rows that needs several statements is refused before anything is written.
