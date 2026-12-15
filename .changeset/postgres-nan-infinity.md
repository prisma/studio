---
"@prisma/studio-core": patch
---

Show `NaN`, `Infinity` and `-Infinity` in PostgreSQL `real` and `double precision` columns instead of NULL. These values used to reach the browser as `null`, so the table view and the SQL view showed them exactly like a missing value, and the cell editor opened empty. The `postgres.js` executor now returns them as their Postgres text (`"NaN"`, `"Infinity"`, `"-Infinity"`), the same way `numeric` values already arrive. Finite values are still returned as numbers. Editing a row whose primary key is one of these values used to fail with "Update failed" and now saves. `numeric` columns were not affected. SQLite and the PGlite executor are not changed by this fix.
