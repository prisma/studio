---
"@prisma/studio-core": patch
---

Fix table filters with an empty value on a NOT NULL column that is not text and has a default, such as an `interval`, `bytea`, date or number column. `=` and `!=` with nothing typed used to fail the query with a database error, because the empty value became the SQL keyword `default`. Now such a filter runs and finds no rows on Postgres, SQLite and MySQL. On a NOT NULL column without a default, an empty value also finds no rows now instead of sending `''`, which Postgres rejected for types such as `interval` and SQLite compared as text. Text columns still compare an empty value with `''`.
