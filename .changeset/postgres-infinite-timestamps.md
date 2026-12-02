---
"@prisma/studio-core": patch
---

PostgreSQL `date`, `timestamp` and `timestamptz` values that a JavaScript `Date` cannot hold, such as `infinity`, `-infinity` and BC dates, now show as their Postgres text. Before, one such value made the whole table look empty, and the SQL view reported "Invalid Date". These values can be edited, and table filters accept `infinity` and `-infinity`. `createPostgresJSExecutor` now wraps the date parsers and serializers of the postgres.js client it receives, so create the executor before the client runs any query.
