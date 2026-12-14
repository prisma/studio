---
"@prisma/studio-core": patch
---

Filter numeric columns by whole numbers above 2^53 exactly. A filter such as `id = 9007199254740993` on a bigint column used to be rounded to `9007199254740992`, showing a different row, and the largest bigint (`9223372036854775807`) failed with "out of range". Such values now keep their typed digits in the query and in the URL, on PostgreSQL, MySQL and SQLite. Pasting such a whole number into a numeric cell also keeps its digits instead of rounding them. SQLite REAL columns are the exception: they store floats, so filters and pastes there still use the rounded number, as before.
