# PostgreSQL Temporal Values

This document is normative for how the `postgres.js` executor decodes and encodes PostgreSQL `date`, `timestamp` and `timestamptz` values, and how the date cell editor reads typed values.

## Scope

- [`data/postgresjs/index.ts`](../data/postgresjs/index.ts): `createPostgresJSExecutor`, `preserveTemporalText`, `normalizeTemporalResult`
- [`ui/hooks/filter-utils.ts`](../ui/hooks/filter-utils.ts): date/time filter validation
- [`ui/studio/input/DateInput.tsx`](../ui/studio/input/DateInput.tsx): blocking, the save-time reason and change detection
- [`ui/studio/input/typed-temporal.ts`](../ui/studio/input/typed-temporal.ts): reading typed dates and timestamps

## Decoding and encoding contract

postgres.js handles OIDs 1082 (`date`), 1114 (`timestamp`) and 1184 (`timestamptz`) through its `Date` type. It parses result text with `new Date(text)` and serializes bound parameters with `new Date(value).toISOString()`. When the client first connects, it builds the array handlers (1182, 1115, 1185) from those element handlers.

- `createPostgresJSExecutor` MUST wrap the client's 1082, 1114 and 1184 parsers and serializers once.
  - A wrapped parser MUST return the original Postgres text when the underlying parser yields an Invalid Date.
  - A wrapped serializer MUST send every string unchanged, so Postgres parses it with its own rules (PRS-1212). A JS `Date` round trip rolls impossible dates over (`2026-02-30` becomes 2 March) and reads text without an offset in the Studio server's timezone, so the stored value would depend on where Studio runs. Postgres instead rejects impossible dates and reads a `timestamptz` without an offset in the database session's zone. This also covers `infinity`, `-infinity` and BC dates.
  - A wrapped serializer MUST still pass real `Date` objects to the postgres.js serializer.
- The wrappers are marked, so several executors created on one client wrap it only once. Clients with no handler for an OID already use text and are left alone.
- Consumers MUST create the executor before the client runs its first query. Otherwise the array handlers already hold the unwrapped element handlers.
- `normalizeTemporalResult` MUST pass string values through unchanged. It only reformats `Date` instances (stored wall-clock values for `date` and `timestamp`).
- An Invalid Date MUST NOT reach `toISOString()` or JSON serialization. The first throws and fails the whole query or write. The second silently turns into `null`.

## Non-finite floating-point values

The same executor applies the text-preserving approach to OIDs 700 (`real`) and 701 (`double precision`), which postgres.js parses with `+text`. Results reach the browser as JSON, where `NaN`, `Infinity` and `-Infinity` would silently become `null` (PRS-1220).

- `createPostgresJSExecutor` MUST wrap the client's 700 and 701 parsers once, with the same marked wrapper as the temporal handlers.
  - A wrapped parser MUST return the original Postgres text (`NaN`, `Infinity`, `-Infinity`) when the underlying parser yields a non-finite number, and the parsed number otherwise.
  - The array parser passes an unquoted `NULL` element to the element parser as the text `NULL`, which also parses as `NaN`. A wrapped parser MUST return `null` for it.
  - Serializers stay as they are: postgres.js sends `'' + value`, so a string such as `NaN` used to match a row reaches Postgres unchanged.
- The array handlers (1021, 1022) follow from the element parsers, so the same "create the executor before the first query" rule applies.
- The same JSON limit applies to writes. `coerceToValue` (`lib/conversionUtils.ts`, used by cell paste and filters) MUST keep numeric text that parses to a non-finite number (`Infinity`, `-Infinity`, `1e999`) as text, as it keeps `NaN`. A JS `Infinity` in a request body would reach the database as `null`.

## UI handling

- Cells render temporal strings as text through `getCell`. They need no per-cell error handling, because text never throws.
- Date/time filter validation MUST accept `infinity` and `-infinity` (case-insensitive) and ISO dates and timestamps (see below). Postgres orders the infinities after and before every finite value, so ordered operators work. Filter values are sent as typed, so one without an offset is read in the database session's zone (how filters treat the grid's display is PRS-1460).

## Typed values in the date cell editor

Studio never guesses what a typed date means (decided 2026-12-10, PRS-1212). `readTypedTemporal` decides whether a draft may be saved and why not; the draft itself is saved exactly as typed. It MUST NOT use a JS `Date` or dayjs to parse, because both roll impossible values over.

- Only ISO year-month-day input is accepted (`2026-03-04`, `2026-03-04 10:00`, `T` or a space, optional seconds and up to 6 decimal places), plus `infinity`, `-infinity` and a trailing ` BC`.
- Other numeric orders (`04/03/2026`, `4.3.2026`, `2026/03/04`) MUST be blocked, never read using the browser's region. The reason lists each valid ISO spelling so the user types the one they mean. A US-order setting is parked as PRS-1470.
- Impossible values MUST be blocked with a short reason: the day past the month's end (with leap years in the proleptic Gregorian calendar Postgres uses), month or day 0 or out of range, year 0, hours past 23 (except `24:00:00`), minutes or seconds past 59, more than 6 decimal places.
- A `date` column MUST block a typed time, and a `timestamp` column MUST block an explicit offset, because the database would silently drop either. A trailing `Z` on a `timestamp` is allowed, because Studio's own display adds it (PRS-1460).
- A `timestamptz` without an offset MUST be blocked. The message offers the viewer's own offset on that date (DST-aware) and UTC; a local time in a spring-forward gap offers UTC only, and one in a fall-back overlap offers both offsets.
- While a draft is blocked, `DateInput` MUST return `"block"` from its save action and disable the Save action. Nothing is shown under the input while the person types (the input's placeholder already shows the format): the reason, with `role="alert"`, appears only when they try to save (Enter, Tab, Save) and is cleared by their next keystroke.
- The reason sits on one line that is always reserved and whose zero width and full minimum width keep it from widening the editor, and the calendar always shows six week rows (`fixedWeeks`), so the editor MUST NOT change size as the person types or when a reason appears. Reasons are kept short enough for that line ("February 2026 has 28 days.", "Day or month? 2026-03-04 or 2026-04-03", "Add a timezone, e.g. +02:00 or Z.").
- The calendar and time fields MUST follow the parsed wall-clock parts for `date` and `timestamp` columns and the moment for `timestamptz`, never a dayjs parse, so a stored `timestamp` shown with a trailing `Z` opens with its own hours. Known gap: the fields are built on a local JS `Date`, so a wall-clock time inside the browser's spring-forward gap (02:30 on 29 March in Berlin) opens an hour later in the fields, and editing only the fields writes that later hour. The changed time is visible in the input before saving.
- Only text the user typed is checked. While the draft still equals the stored value it is never blocked, because the database already accepted it (a MySQL `DATE` currently arrives with a time part, PRS-1256).
- Date/time filter values are validated with the same reader, because they reach the database as typed: `Date.parse` forms such as `2026-03-04 10:00 GMT+0100` are read differently by Postgres. When the column's format is known, its own kind's rules and range apply: a `date` filter takes no time and a `timestamp` filter no offset. A `timestamptz` filter may still omit the offset and is then read in the database session's zone; how filters should treat that is PRS-1460. Without a format, any of the three kinds is accepted. AI-generated filters are asked for ISO 8601 values, with an offset only for timezone columns.
- Change detection MUST compare `readTypedTemporal` keys: the same date, wall-clock time or moment typed two ways is unchanged, and a `timestamp` is compared without the browser's timezone. Text Studio can't read is compared as typed, so switching between `infinity` and `-infinity` is a real change.
- These rules apply to every database whose date columns use `DateInput` (Postgres and MySQL). SQLite date-like columns are edited as text.

## Testing

- [`data/postgresjs/temporal-values.ppg-dev.test.ts`](../data/postgresjs/temporal-values.ppg-dev.test.ts) covers table queries, SQL view queries, filters and row updates against real Postgres.
- [`data/postgresjs/index.test.ts`](../data/postgresjs/index.test.ts) covers the parser and serializer wrappers and result normalization.
- [`data/postgresjs/temporal-writes.ppg-dev.test.ts`](../data/postgresjs/temporal-writes.ppg-dev.test.ts) saves through the adapter under two non-UTC server timezones and checks the stored values. ppg-dev runs a single database session and a connection that has had a query rejected can answer later queries out of step, so each test saves through its own connection and reads back through a fresh one.
- [`data/mysql-core/temporal-writes.test.ts`](../data/mysql-core/temporal-writes.test.ts) and [`data/sqlite-core/temporal-writes.test.ts`](../data/sqlite-core/temporal-writes.test.ts) check the same round trip on MySQL and SQLite.
- [`ui/studio/input/typed-temporal.test.ts`](../ui/studio/input/typed-temporal.test.ts) and [`ui/studio/input/DateInput.test.tsx`](../ui/studio/input/DateInput.test.tsx) cover reading, blocking and change detection.
- [`e2e/date-entry.e2e.ts`](../e2e/date-entry.e2e.ts) types into the grid in a real browser with en-GB and en-US locales, a Berlin browser and a Johannesburg server, and checks the stored values, that nothing shows while a date is typed key by key, that a reason appears only on Enter, and that the editor keeps its size and the reason is not cut off.
