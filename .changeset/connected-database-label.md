---
"@prisma/studio-core": minor
---

Show which database Studio is connected to. The sidebar names the database under a `Database` heading above the schema picker, using the name the database reports (`current_database()`, `database()` or the SQLite file name) or a `databaseLabel` passed by the embedding host. A new `formatDatabaseLabel` helper strips credentials from labels: connection URLs and key=value connection strings become `host:port/database`, and other text is cut at the first secret (a password, secret, token, auth, key, credentials or API key field, a user name, a `Bearer` token, or a keyless token such as a JWT), found even when hidden with invisible or look-alike characters; labels without secrets are shown as written, and labels over 2,000 characters are dropped. An opt-in `documentTitle` prop puts the database in the browser tab title, database name first (`template1 · localhost:51214 · Prisma Studio`).
