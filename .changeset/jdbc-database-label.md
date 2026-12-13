---
"@prisma/studio-core": patch
---

`formatDatabaseLabel` no longer shows a password from a URL that carries key=value properties in its host or path, such as SQL Server's `sqlserver://host;user=sa;password=…`. Such a URL is now dropped, so Studio falls back to the name the database reports. JDBC URLs are also read without their `jdbc:` prefix: `jdbc:postgresql://db.example.com:5432/app` becomes `db.example.com:5432/app` instead of `jdbc:db.example.com:5432/app`.
