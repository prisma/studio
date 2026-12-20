# Column Stats Architecture

This document is normative for column stats: the popover a column header's chart button opens, showing a column's distinct values, most common values and NULL share.

## Canonical Components

- [`data/adapter.ts`](../data/adapter.ts): optional `Adapter.columnStats`, `ColumnStats`, `AdapterColumnStatsResult`
- [`data/postgres-core/column-stats.ts`](../data/postgres-core/column-stats.ts): the catalog query and the row parser
- [`ui/studio/grid/ColumnStatsPopover.tsx`](../ui/studio/grid/ColumnStatsPopover.tsx): the button and popover
- [`ui/studio/grid/DataGridHeader.tsx`](../ui/studio/grid/DataGridHeader.tsx) and [`column-header.md`](column-header.md): where the button sits

## Rules

- Column stats MUST come from the database's own statistics, never from scanning the table. There are no fallback queries and Studio never runs `ANALYZE`.
- `Adapter.columnStats` is optional. Its presence is the capability: the UI offers column stats only when it is defined. Only the PostgreSQL adapter implements it.
- The PostgreSQL adapter runs one catalog query per popover open, with `COLUMN_STATS_TIMEOUT_MS` (5 s) combined with the caller's abort signal. A timeout is reported as a plain sentence; other failures pass the database's message through.
- The query reads `pg_stats` joined to `pg_class` (for `reltuples`) and `pg_stat_user_tables` (for the later of `last_analyze` and `last_autoanalyze`). Schema, table and column names are bound parameters.
- `pg_stats` keeps a separate `inherited = true` row for a table together with its inheritance or partition children. The query uses that row when the table has children (`relhassubclass`) or is partitioned (`relkind = 'p'`), matching the table view, which reads the parent with its children.
- `most_common_vals` is an `anyarray`, which cannot be unnested, so it is printed as text and read back as `text[]`. When that does not split one-to-one with `most_common_freqs` (element types with their own delimiter), no values are shown rather than mismatched ones. Array columns show whole-array values; `most_common_elems` is out of scope.
- `n_distinct`: positive is a count; negative is minus the distinct share of rows, multiplied by `reltuples`; `-1` means every value is unique; `0`, or a negative value with unknown `reltuples`, is shown as unknown.
- No `pg_stats` row (never analysed, or the user may not read the column, since `pg_stats` hides such rows) MUST show "No statistics yet", not an error.

## Presentation

- Laid out like Eclipse's Metrics Summary Card: a muted uppercase monospace `COLUMN · TYPE` label with an "estimate" badge, the distinct count as the one large number, ranked share bars for up to 10 most common values, an "N other values" row, and a NULL row below a divider. The word is NULL, never "Empty".
- Colours are tokens only: value bars `bg-chart-1`, other values and NULL `bg-muted-foreground`, tracks `bg-muted`. Values never get different hues.
- The footer says the numbers come from Postgres statistics, when they were updated (`2h ago`), and that they cover the whole table, not the current filter.
- The share bars are a documented non-standard composite (see [`non-standard-ui.md`](non-standard-ui.md)).

## Demo

Autovacuum never runs in Prisma Postgres dev, so `demo/ppg-dev/seed-database.ts` ends with `analyze`; without it every column would show "No statistics yet".

## Testing Requirements

- Parser unit tests for `n_distinct` (positive, negative, `-1`, unknown), `null_frac`, most common values, the other values share and count, and missing statistics.
- Real-PGlite adapter tests for skewed data, inheritance and partition parents, a never-analysed table, names that need quoting, and the MySQL and SQLite adapters lacking the method.
- `e2e/column-stats.e2e.ts` against the Postgres demo: the popover's numbers on a table with a known distribution, dark mode, the analysed seed, keyboard access, the empty state, and no button in the SQL view.
