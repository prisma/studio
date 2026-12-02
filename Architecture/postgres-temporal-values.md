# PostgreSQL Temporal Values

This document is normative for how the `postgres.js` executor decodes PostgreSQL `date`, `timestamp` and `timestamptz` values.

## Scope

- [`data/postgresjs/index.ts`](../data/postgresjs/index.ts): `createPostgresJSExecutor`, `preserveTemporalTextOutsideDateRange`, `normalizeTemporalResult`
- [`ui/hooks/filter-utils.ts`](../ui/hooks/filter-utils.ts): date/time filter validation
- [`ui/studio/input/DateInput.tsx`](../ui/studio/input/DateInput.tsx): save change detection

## Decoding and encoding contract

postgres.js handles OIDs 1082 (`date`), 1114 (`timestamp`) and 1184 (`timestamptz`) through its `Date` type. It parses result text with `new Date(text)` and serializes bound parameters with `new Date(value).toISOString()`. When the client first connects, it builds the array handlers (1182, 1115, 1185) from those element handlers.

- `createPostgresJSExecutor` MUST wrap the client's 1082, 1114 and 1184 parsers and serializers once.
  - A wrapped parser MUST return the original Postgres text when the underlying parser yields an Invalid Date.
  - A wrapped serializer MUST send a string unchanged when `new Date(string)` is invalid, so Postgres parses its own syntax.
  - This covers `infinity`, `-infinity` and BC dates. Every other value MUST be handled exactly as before.
- The wrappers are marked, so several executors created on one client wrap it only once. Clients with no handler for an OID already use text and are left alone.
- Consumers MUST create the executor before the client runs its first query. Otherwise the array handlers already hold the unwrapped element handlers.
- `normalizeTemporalResult` MUST pass string values through unchanged. It only reformats `Date` instances (stored wall-clock values for `date` and `timestamp`).
- An Invalid Date MUST NOT reach `toISOString()` or JSON serialization. The first throws and fails the whole query or write. The second silently turns into `null`.

## UI handling

- Cells render temporal strings as text through `getCell`. They need no per-cell error handling, because text never throws.
- Date/time filter validation MUST accept `infinity` and `-infinity` (case-insensitive) alongside anything `Date.parse` understands. Postgres orders them after and before every finite value, so ordered operators work.
- `DateInput` change detection MUST compare values dayjs cannot parse as typed text. Switching between `infinity` and `-infinity` is then a real change.

## Testing

- [`data/postgresjs/temporal-values.ppg-dev.test.ts`](../data/postgresjs/temporal-values.ppg-dev.test.ts) covers table queries, SQL view queries, filters and row updates against real Postgres.
- [`data/postgresjs/index.test.ts`](../data/postgresjs/index.test.ts) covers the parser and serializer wrappers and result normalization.
