# PostgreSQL Temporal Values

This document is normative for how the `postgres.js` executor decodes and encodes PostgreSQL `date`, `timestamp` and `timestamptz` values, and how the date cell editor reads typed values.

## Scope

- [`data/postgresjs/index.ts`](../data/postgresjs/index.ts): `createPostgresJSExecutor`, `preserveTemporalText`, `normalizeTemporalResult`
- [`ui/hooks/filter-utils.ts`](../ui/hooks/filter-utils.ts): date/time filter validation
- [`ui/studio/input/DateInput.tsx`](../ui/studio/input/DateInput.tsx): blocking, preview and save change detection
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

## UI handling

- Cells render temporal strings as text through `getCell`. They need no per-cell error handling, because text never throws.
- Date/time filter validation MUST accept `infinity` and `-infinity` (case-insensitive) and ISO dates and timestamps (see below). Postgres orders the infinities after and before every finite value, so ordered operators work. Filter values are sent as typed, so one without an offset is read in the database session's zone (how filters treat the grid's display is PRS-1460).

## Typed values in the date cell editor

Studio never guesses what a typed date means (decided 2026-12-10, PRS-1212). `readTypedTemporal` decides whether a draft may be saved and describes it in words; the draft itself is saved exactly as typed. It MUST NOT use a JS `Date` or dayjs to parse, because both roll impossible values over.

- Only ISO year-month-day input is accepted (`2026-03-04`, `2026-03-04 10:00`, `T` or a space, optional seconds and up to 6 decimal places), plus `infinity`, `-infinity` and a trailing ` BC`.
- Other numeric orders (`04/03/2026`, `4.3.2026`, `2026/03/04`) MUST be blocked, never read using the browser's region. The message lists each valid ISO spelling so the user types the one they mean. A US-order setting is parked as PRS-1470.
- Impossible values MUST be blocked with a short reason: the day past the month's end (with leap years in the proleptic Gregorian calendar Postgres uses), month or day 0 or out of range, year 0, hours past 23 (except `24:00:00`), minutes or seconds past 59, more than 6 decimal places.
- A `date` column MUST block a typed time, and a `timestamp` column MUST block an explicit offset, because the database would silently drop either. A trailing `Z` on a `timestamp` is allowed, because Studio's own display adds it (PRS-1460).
- A `timestamptz` without an offset MUST be blocked. The message offers the viewer's own offset on that date (DST-aware) and UTC; a local time in a spring-forward gap offers UTC only, and one in a fall-back overlap offers both offsets.
- While a draft is blocked, `DateInput` MUST return `"block"` from its save action and disable the Save action. The reason (with `role="alert"`) MUST NOT appear while the person is typing: it appears when they press Enter or after typing pauses for `DATE_INPUT_PROBLEM_DELAY_MS` (1 second); until then a quiet format hint shows. A valid draft shows its reading in words.
- The preview, hint and reason share one fixed-height slot (three lines) whose zero width and full minimum width keep long text from widening the editor, and the calendar always shows six week rows (`fixedWeeks`). The editor MUST NOT change size as the person types. Messages are kept short enough to fit the slot; the examples in them use the cell's stored value where it has one.
- The calendar and time fields MUST follow the parsed wall-clock parts for `date` and `timestamp` columns and the moment for `timestamptz`, never a dayjs parse, so a stored `timestamp` shown with a trailing `Z` opens with its own hours. Known gap: the fields are built on a local JS `Date`, so a wall-clock time inside the browser's spring-forward gap (02:30 on 29 March in Berlin) opens an hour later in the fields, and editing only the fields writes that later hour. The preview line shows the changed time before saving.
- Only text the user typed is checked. While the draft still equals the stored value it is never blocked, because the database already accepted it (a MySQL `DATE` currently arrives with a time part, PRS-1256).
- Date/time filter values are validated with the same reader (any of the three kinds), because they reach the database as typed: `Date.parse` forms such as `2026-03-04 10:00 GMT+0100` are read differently by Postgres. AI-generated filters are asked for ISO 8601 values.
- Change detection MUST compare `readTypedTemporal` keys: the same date, wall-clock time or moment typed two ways is unchanged, and a `timestamp` is compared without the browser's timezone. Text Studio can't read is compared as typed, so switching between `infinity` and `-infinity` is a real change.
- These rules apply to every database whose date columns use `DateInput` (Postgres and MySQL). SQLite date-like columns are edited as text.

## Testing

- [`data/postgresjs/temporal-values.ppg-dev.test.ts`](../data/postgresjs/temporal-values.ppg-dev.test.ts) covers table queries, SQL view queries, filters and row updates against real Postgres.
- [`data/postgresjs/index.test.ts`](../data/postgresjs/index.test.ts) covers the parser and serializer wrappers and result normalization.
- [`data/postgresjs/temporal-writes.ppg-dev.test.ts`](../data/postgresjs/temporal-writes.ppg-dev.test.ts) saves through the adapter under two non-UTC server timezones and checks the stored values. ppg-dev runs a single database session and a connection that has had a query rejected can answer later queries out of step, so each test saves through its own connection and reads back through a fresh one.
- [`data/mysql-core/temporal-writes.test.ts`](../data/mysql-core/temporal-writes.test.ts) and [`data/sqlite-core/temporal-writes.test.ts`](../data/sqlite-core/temporal-writes.test.ts) check the same round trip on MySQL and SQLite.
- [`ui/studio/input/typed-temporal.test.ts`](../ui/studio/input/typed-temporal.test.ts) and [`ui/studio/input/DateInput.test.tsx`](../ui/studio/input/DateInput.test.tsx) cover reading, blocking and change detection.
- [`e2e/date-entry.e2e.ts`](../e2e/date-entry.e2e.ts) types into the grid in a real browser with en-GB and en-US locales, a Berlin browser and a Johannesburg server, and checks the stored values, that no reason shows while a valid date is typed key by key, and that the editor keeps its size and the reason is not cut off.
