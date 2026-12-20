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
- The PostgreSQL adapter runs one catalog query per popover open, aborted after `COLUMN_STATS_TIMEOUT_MS` (5 s) or when the caller's signal aborts (combined by hand with an `AbortController`, so it does not depend on `AbortSignal.any`). A timeout is reported as a plain sentence; other failures pass the database's message through, with a line saying to reopen to try again.
- The query reads `pg_stats` joined to `pg_class` (for `reltuples`) and `pg_stat_user_tables` (for the later of `last_analyze` and `last_autoanalyze`). Schema, table and column names are bound parameters.
- `pg_stats` keeps a separate `inherited = true` row for a table together with its inheritance or partition children. The query uses that row when the table has children (`relhassubclass`) or is partitioned (`relkind = 'p'`), matching the table view, which reads the parent with its children. That row's negative `n_distinct` is a share of all rows in the tree, so the row count it is multiplied by is the sum of `reltuples` over the parent and its descendants (partitioned parents hold no rows), or unknown when any of them was never analysed. Studio's introspection does not list partitioned tables today, so the `relkind = 'p'` case only matters to other adapter callers.
- `most_common_vals` is an `anyarray`, which cannot be unnested, so it is printed as text and read back as `text[]`. When that does not split one-to-one with `most_common_freqs` (element types with their own delimiter), no values are shown rather than mismatched ones. Array columns show whole-array values; `most_common_elems` is out of scope.
- `n_distinct`: positive is a count; negative is minus the distinct share of rows, multiplied by the row count; `-(1 - null_frac)` (exactly `-1` without NULLs) means every non-NULL value is unique; `0`, or a negative value with an unknown row count, is shown as unknown.
- The parser keeps at most `MAX_COMMON_VALUES` (10) most common values; the other values' share and count are computed after that cut, so every row is accounted for once.
- No `pg_stats` row (never analysed, or the user may not read the column, since `pg_stats` hides such rows) MUST show "No statistics yet", not an error.
- Views never have statistics. The result says so (`isView`), and the popover says "No statistics for views" instead of promising statistics after the next analyse.
- The popover content is portalled, but React events still bubble to the header cell, which is a drag handle, so it stops `mousedown` and `pointerdown`: selecting text in it must never reorder columns.

## Presentation

- Laid out like Eclipse's Metrics Summary Card: a muted uppercase monospace `COLUMN · TYPE` label with an "estimate" badge, the distinct count as the one large number, ranked share bars for up to 10 most common values, an "N other values" row, and a NULL row below a divider. The word is NULL, never "Empty".
- Colours are tokens only: value bars `bg-chart-1`, other values and NULL `bg-muted-foreground`, tracks `bg-muted`. Values never get different hues.
- The footer says the numbers come from Postgres statistics, when they were updated (`2h ago`), and that they cover the whole table, not the current filter.
- The share bars are a documented non-standard composite (see [`non-standard-ui.md`](non-standard-ui.md)).

## Demo

Autovacuum never runs in Prisma Postgres dev, so `demo/ppg-dev/seed-database.ts` ends with `analyze`; without it every column would show "No statistics yet".

## Testing Requirements

- Parser unit tests for `n_distinct` (positive, negative, `-1`, unknown), `null_frac`, most common values, the other values share and count, and missing statistics.
- Parser tests for more than 10 common values and a unique column with NULLs.
- Real-PGlite adapter tests for skewed data, inheritance and partition parents (including an empty parent over unique children), a never-analysed table, a view, names that need quoting, the timeout, and the MySQL and SQLite adapters lacking the method.
- `e2e/column-stats.e2e.ts` against the Postgres demo: the popover's numbers on a table with a known distribution, dark mode, the analysed seed, keyboard access, dragging inside the popover leaving the column order alone, the empty state, and no button in the SQL view.
