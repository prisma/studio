---
"@prisma/studio-core": patch
---

Keep whole numbers above 2^53 exact in numeric filters and pastes. A filter such as `id = 9007199254740993` on a bigint column used to be rounded to `9007199254740992`, showing a different row, and the largest bigint (`9223372036854775807`) failed with "out of range". A whole number written as plain digits, optionally signed, now keeps its typed digits in the query and in the URL on PostgreSQL, MySQL and SQLite, and pasting one into a numeric cell sends those digits too. Two limits remain: other notations such as `9007199254740993.0` or `9.007199254740993e15` are still rounded, and floating-point columns (such as PostgreSQL `double precision` or SQLite `REAL`) still hold and match the rounded value.
