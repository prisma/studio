---
"@prisma/studio-core": patch
---

Open Studio with Prisma ORM PostgreSQL connection strings. `?schema=`, `connection_limit`, `pool_timeout`, `pgbouncer`, `statement_cache_size`, `socket_timeout`, `sslaccept`, and `sslidentity` are consumed client-side and no longer forwarded to the server, which used to reject them with `unrecognized configuration parameter "..."` (PRS-1367). Fatal `unrecognized configuration parameter` errors are now also reworded to name the parameter and point at the connection string.
