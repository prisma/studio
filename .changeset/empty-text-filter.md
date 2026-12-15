---
"@prisma/studio-core": patch
---

A text filter with an empty value now matches: `=` with nothing typed finds rows whose text is empty, and `!=` finds rows with non-empty text, on PostgreSQL, MySQL and SQLite. The filter used to compare the column against NULL and find nothing, or, on a NOT NULL column with a default, failed the query with an error.
