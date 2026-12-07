# PostgreSQL Temporal Values

This document is normative for how the `postgres.js` executor decodes PostgreSQL `date`, `timestamp` and `timestamptz` values.

## Scope

- [`data/postgresjs/index.ts`](../data/postgresjs/index.ts): `createPostgresJSExecutor`, `preserveTemporalTextOutsideDateRange`, `normalizeTemporalResult`, `canonicalizeTimestampText`
- [`ui/hooks/filter-utils.ts`](../ui/hooks/filter-utils.ts): date/time filter validation
- [`ui/studio/input/DateInput.tsx`](../ui/studio/input/DateInput.tsx): save change detection

## Decoding and encoding contract

postgres.js handles OIDs 1082 (`date`), 1114 (`timestamp`) and 1184 (`timestamptz`) through its `Date` type. It parses result text with `new Date(text)` and serializes bound parameters with `new Date(value).toISOString()`. A JS `Date` only keeps milliseconds, so `timestamp(n)` and `timestamptz(n)` values with sub-millisecond digits lose them on read and on write. When the client first connects, it builds the array handlers (1182, 1115, 1185) from those element handlers.

- `createPostgresJSExecutor` MUST wrap the client's 1082, 1114 and 1184 parsers and serializers once.
  - A wrapped `date` parser MUST return the original Postgres text when the underlying parser yields an Invalid Date.
  - Wrapped `timestamp` and `timestamptz` parsers MUST always return the original Postgres text, so every stored fractional digit survives the read.
  - A wrapped serializer MUST send a string unchanged, so Postgres parses its own syntax byte-for-byte. Non-string parameters keep the underlying serializer.
  - This covers `infinity`, `-infinity` and BC dates.
- The wrappers are marked, so several executors created on one client wrap it only once. Clients with no handler for an OID already use text and are left alone.
- Consumers MUST create the executor before the client runs its first query. Otherwise the array handlers already hold the unwrapped element handlers.

## Canonical text form

`normalizeTemporalResult` rewrites `timestamp` and `timestamptz` values (OIDs 1114, 1115, 1184, 1185) to one canonical text form: `YYYY-MM-DDTHH:mm:ss[.fraction]Z`.

- `canonicalizeTimestampText` keeps the fractional digits exactly as Postgres emitted them; Postgres trims trailing zeros, so the canonical text round-trips into a `ts::text` comparison byte-for-byte.
- For `timestamptz` text with a numeric offset, the wall clock shifts to UTC. `timestamp` text without an offset is treated as UTC.
- Text the pattern does not cover (`infinity`, `-infinity`, BC dates) passes through unchanged.
- `Date` instances that still reach normalization (the after-connect array edge case) keep the old reformatting: wall-clock for `date` and `timestamp`, `toISOString()` for `timestamptz`.
- An Invalid Date MUST NOT reach `toISOString()` or JSON serialization. The first throws and fails the whole query or write. The second silently turns into `null`.

## UI handling

- Cells render temporal strings as text through `getCell`. They need no per-cell error handling, because text never throws.
- Date/time filter validation MUST accept `infinity` and `-infinity` (case-insensitive) alongside anything `Date.parse` understands. Postgres orders them after and before every finite value, so ordered operators work.
- `DateInput` change detection MUST build its comparison key from the full fractional-seconds text, not from a dayjs `format()` (which caps at milliseconds): replacing the `SSS` token of the column format with the value's own fraction keeps sub-millisecond edits detectable and equivalent-notation saves inert. Values dayjs cannot parse (`infinity`, `-infinity`) MUST be compared as typed text, so switching between them is a real change.
- Calendar and time-part edits rebuild the value from a dayjs object, which cannot hold digits beyond milliseconds; they MUST graft the fractional seconds of the current text back onto the formatted result.

## Testing

- [`data/postgresjs/temporal-values.ppg-dev.test.ts`](../data/postgresjs/temporal-values.ppg-dev.test.ts) covers table queries, SQL view queries, filters and row updates against real Postgres, including microsecond precision on read and write.
- [`data/postgresjs/index.test.ts`](../data/postgresjs/index.test.ts) covers the parser and serializer wrappers and result normalization, including microsecond canonicalization.
