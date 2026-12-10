---
"@prisma/studio-core": patch
---

Connect to PostgreSQL when the connection string contains `uselibpqcompat`, for example `?sslmode=require&uselibpqcompat=true`. Before, the server refused the connection with `unrecognized configuration parameter "uselibpqcompat"`. `createPostgresJSConnectionConfig` now removes the parameter from the connection string and applies its meaning, as node-postgres does: with `uselibpqcompat=true`, `sslmode=require` encrypts without verifying the certificate and `sslmode=verify-full` verifies the certificate and the host name; with any other value, every `sslmode` except `disable` verifies the certificate and the host name. Connection strings without `uselibpqcompat` behave as before (PRS-1468).
