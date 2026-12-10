---
"@prisma/studio-core": patch
---

The save confirmation now says what will be written in plain words, counting new and changed rows separately: "Insert 1 new row into the database?", "Update 2 rows in the database?" or "Insert 1 row and update 2 rows in the database?". Before, it described every save, including brand-new rows, as "Commit N updated rows" (PRS-1388).
