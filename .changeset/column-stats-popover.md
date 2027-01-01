---
"@prisma/studio-core": minor
---

See a PostgreSQL column's shape without writing SQL. A new chart button in the column header, next to pin and sort, opens column stats: the estimated number of distinct values, the most common values with their share of rows, the share of all other values, and the share of NULLs. Studio reads Postgres's own statistics (`pg_stats`) with one catalog query, so the numbers appear at once on any table and never scan it. They are labelled as estimates, say when Postgres last analysed the table, and cover the whole table rather than the current filter. A table Postgres has not analysed yet shows "No statistics yet", and a view says Postgres keeps no statistics for views. Adapters gain an optional `columnStats` method; only the PostgreSQL adapter implements it, so MySQL and SQLite show no button.
