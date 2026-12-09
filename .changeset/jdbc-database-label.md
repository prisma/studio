---
"@prisma/studio-core": patch
---

`formatDatabaseLabel` now reads JDBC URLs. `jdbc:postgresql://db.example.com:5432/app` becomes `db.example.com:5432/app` instead of `jdbc:db.example.com:5432/app`, and a JDBC URL it can't read (SQL Server's `;key=value` form) is dropped instead of showing as `jdbc`, so Studio falls back to the name the database reports.
