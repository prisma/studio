---
"@prisma/studio-core": patch
---

Fix table filters with an empty value on a NOT NULL column that has a default and is not a text column, such as a Postgres `interval` or `bytea` column or a SQLite `datetime` or `blob` column. `=` and `!=` with nothing typed used to fail the query with a database error, because the empty value became the SQL keyword `default`. Now the filter compares with NULL, as it already did on nullable columns: it runs and finds no rows on Postgres, SQLite and MySQL. A filter whose empty value reaches Studio from a URL or an embedder (for example on a number, timestamp or enum column with a default) also finds no rows instead of failing, and `is` / `is not` with an empty value check for NULL there. Text columns, columns without a default, and saving values are unchanged.
