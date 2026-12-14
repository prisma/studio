---
"@prisma/studio-core": patch
---

Connect to PostgreSQL when the connection string contains `uselibpqcompat`, for example `?sslmode=require&uselibpqcompat=true`. Before, the server refused the connection with `unrecognized configuration parameter "uselibpqcompat"`. `createPostgresJSConnectionConfig` now removes the parameter and applies its meaning, as node-postgres does: with `uselibpqcompat=true`, `sslmode` keeps its libpq meaning (`require` encrypts without verifying the server certificate unless `sslrootcert` is given, which makes it `verify-ca`; `verify-full` verifies the certificate and the host name); with any other value, every `sslmode` except `disable` verifies the certificate and the host name (PRS-1468).

These changes also apply to connection strings without `uselibpqcompat`:

- `sslmode=verify-ca` with `sslcert` and `sslkey` but no `sslrootcert` now checks the server's host name as well as its certificate chain, as `sslmode=verify-ca` without any certificate files already did. With `sslrootcert`, `verify-ca` still checks the chain only.
- A connection string with SSL file parameters (`sslrootcert`, `sslcert`, `sslkey`, `sslpassword`) is now read the way postgres.js reads every connection string. Text after `#` is the URL fragment, so parameters written there are ignored and `#...` no longer ends up in the last value; put every parameter before the `#`. Spaces and control characters around the string are trimmed, and tabs and newlines inside it are removed.
