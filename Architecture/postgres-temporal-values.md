# PostgreSQL Temporal Values

This document is normative for how the `postgres.js` executor decodes PostgreSQL `date`, `timestamp` and `timestamptz` values.

## Scope

- [`data/postgresjs/index.ts`](../data/postgresjs/index.ts): `createPostgresJSExecutor`, `preserveTemporalTextOutsideDateRange`, `normalizeTemporalResult`
- [`ui/hooks/filter-utils.ts`](../ui/hooks/filter-utils.ts): date/time filter validation
- [`ui/studio/input/DateInput.tsx`](../ui/studio/input/DateInput.tsx): save change detection

## Decoding and encoding contract

postgres.js handles OIDs 1082 (`date`), 1114 (`timestamp`) and 1184 (`timestamptz`) through its `Date` type. It parses result text with `new Date(text)` and serializes bound parameters with `new Date(value).toISOString()`. A JS `Date` only keeps millisecond precision, so parsing through it truncates microseconds and writing the truncated value back changes what is stored. When the client first connects, it builds the array handlers (1182, 1115, 1185) from those element handlers.

- `createPostgresJSExecutor` MUST wrap the client's 1082, 1114 and 1184 parsers and serializers once.
  - The 1082 parser MUST return the original Postgres text when the underlying parser yields an Invalid Date.
  - The 1114 and 1184 parsers MUST NOT produce `Date` instances. They MUST rewrite Postgres text into a UTC string that keeps every fractional digit: `2026-03-29 01:59:59.999999+01` becomes `2026-03-29T00:59:59.999999Z`, and a `timestamp` keeps its wall-clock fields with a `Z` appended, which Postgres ignores on input. Text that does not match Postgres's ISO output shape, or whose UTC conversion would leave the four-digit year range, MUST be passed through unchanged.
  - A wrapped serializer MUST send a string unchanged when `new Date(string)` is invalid, so Postgres parses its own syntax.
  - This covers `infinity`, `-infinity` and BC dates.
- postgres.js asks the server for the parameter types of every query before binding. A string change for a `timestamp` or `timestamptz` column is therefore bound with that column's OID and would be serialized with `new Date(value).toISOString()`, silently truncating microseconds before Postgres ever sees the value.
  - The 1114 and 1184 serializers MUST send strings unchanged. Postgres parses the canonical strings the parsers produce (and its own earlier output) directly, so a displayed value round-trips byte-for-byte.
  - `Date` values still serialize through postgres.js, which is safe: a `Date` cannot hold microseconds anyway, and the 1114 and 1184 parsers keep them out of read results.
- The wrappers are marked, so several executors created on one client wrap it only once. Clients with no handler for an OID already use text and are left alone.
- Consumers MUST create the executor before the client runs its first query. Otherwise the array handlers already hold the unwrapped element handlers.
- `normalizeTemporalResult` MUST pass string values through unchanged. It only reformats `Date` instances (stored wall-clock values for `date` columns).
- An Invalid Date MUST NOT reach `toISOString()` or JSON serialization. The first throws and fails the whole query or write. The second silently turns into `null`.

## UI handling

- Cells render temporal strings as text through `getCell`. They need no per-cell error handling, because text never throws.
- Date/time filter validation MUST accept `infinity` and `-infinity` (case-insensitive) alongside anything `Date.parse` understands. Postgres orders them after and before every finite value, so ordered operators work.
- `DateInput` change detection MUST compare values dayjs cannot parse as typed text. Switching between `infinity` and `-infinity` is then a real change.
- `DateInput` change detection MUST compare fractional seconds beyond milliseconds by source text. dayjs's formatter stops at milliseconds, so formatting both sides would hide `.123456` typed over `.123` and the extra digits would be silently dropped instead of saved.

## Testing

- [`data/postgresjs/temporal-values.ppg-dev.test.ts`](../data/postgresjs/temporal-values.ppg-dev.test.ts) covers table queries, SQL view queries, filters and row updates against real Postgres.
- [`data/postgresjs/index.test.ts`](../data/postgresjs/index.test.ts) covers the parser and serializer wrappers and result normalization.
