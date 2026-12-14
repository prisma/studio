---
"@prisma/studio-core": patch
---

Connect to PostgreSQL when the connection string contains `uselibpqcompat`, for example `?sslmode=require&uselibpqcompat=true`. Before, the server refused the connection with `unrecognized configuration parameter "uselibpqcompat"`. `createPostgresJSConnectionConfig` now removes the parameter. With `uselibpqcompat=true`, `sslmode` keeps the meaning Studio already uses (`require` encrypts without verifying the server certificate unless `sslrootcert` is given, which makes it check the chain as `verify-ca` does; `verify-full` verifies the certificate and the host name). With any other value, Studio follows node-postgres: every `sslmode` except `disable`, and SSL file parameters without `sslmode`, verify the certificate and the host name (PRS-1468).

These changes also apply to connection strings without `uselibpqcompat`:

- `sslmode=verify-ca` with client certificate parameters (`sslcert`, `sslkey` or `sslpassword`) but no `sslrootcert` now checks the server's host name as well as its certificate chain, as `sslmode=verify-ca` without them already did. With `sslrootcert`, `verify-ca` still checks the chain only.
- `ssl`, `sslmode`, `sslrootcert`, `sslcert`, `sslkey`, `sslpassword` and `uselibpqcompat` written after a `#` are refused with an error. postgres.js reads everything after `#` as the URL fragment and ignores it. Write a `#` inside a value as `%23`. Before, they were read when SSL file parameters were present, and ignored otherwise.
- A connection string with SSL file parameters is now read the way postgres.js reads every connection string: spaces and control characters around it are trimmed, tabs and newlines inside it are removed, and a fragment no longer ends up in the last value.
