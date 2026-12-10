---
"@prisma/studio-core": patch
---

Connect to PostgreSQL when the connection string contains `uselibpqcompat`, for example `?sslmode=require&uselibpqcompat=true`. Before, the server refused the connection with `unrecognized configuration parameter "uselibpqcompat"`. `createPostgresJSConnectionConfig` now removes the parameter before connecting. `sslmode` keeps its libpq meaning with or without it: `require` encrypts without verifying the certificate, and `verify-full` verifies the certificate and the host name (PRS-1468).
