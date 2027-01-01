# Benchmark Architecture

This document is normative for Studio's performance benchmark: how it is
laid out, what a results file contains and how the harness keeps real data
safe.

## Why it exists

Table-speed fixes need numbers that can be repeated: the same queries, on the
same data, timed the same way, before and after a change. The benchmark gives
every suite one results format, one set of statistics and one guard, so a
query run, a browser run and a CI comparison all read and write the same
files.

## Layout

| Folder | What it holds |
| --- | --- |
| `bench/core` | Results format, statistics, environment capture, secret redaction, the database guard, the embedded PostgreSQL server, the summary printer and the results writer. Shared by every suite. |
| `bench/datasets` | Generates and seeds the datasets (see Query benchmark). |
| `bench/data` | The query benchmark: scenarios, measuring, EXPLAIN and the `pnpm bench:data` runner. |
| `bench/compare` | `pnpm bench:compare`: compares a results file with a baseline (see CI reporting job). |
| `bench/baselines` | The committed CI baseline of the query benchmark (see Updating the baseline). |
| `bench/history` | Records CI runs in the benchmark history on the `bench-history` branch (see Benchmark history). |
| `bench/package.json` | A private package for the heavy dependencies (see below). Never published. |
| `bench/targets` | Where Studio runs during a browser benchmark: the target interface and the local production-build target (see Benchmark targets). |
| `bench/ui` | The browser benchmark, `pnpm bench:ui`: the in-page probe, the scenarios, the UI budgets and the runner (see Browser benchmark). |

Suites add their own folders next to `bench/core` and their own sections
below.

The benchmark is not part of the published package: `package.json` `files`
lists only `dist` and `NOTICE`, and nothing under `ui/`, `data/` or `lib/`
imports `bench/`.

## Heavy dependencies

Dependencies only the benchmark needs, `embedded-postgres` (PostgreSQL server
binaries, about 310 MB on an arm64 Mac) and DuckDB (about 68 MB, generates the
TPC-H data), live in the private package
`bench/package.json` with its own lockfile, not in the root `package.json`,
so a plain `pnpm install` gets none of them.

- `pnpm bench:install` installs them into `bench/node_modules`
  (`--frozen-lockfile`, so CI and every machine get the same versions).
  `pnpm bench:data` runs it first, so the first run installs them.
- `bench/core/bench-dependencies.ts` loads them at run time. When they are
  missing it throws `BenchDependenciesMissingError`, which says to run
  `pnpm bench:install`.
- Tests that need a real server (`*.postgres.test.ts` under `bench/`) are
  skipped when the dependencies are missing, so `pnpm test` works without
  them. The `ci` workflow does not install them; the `bench` workflow does
  and runs them (see CI reporting job). Elsewhere they only run where someone
  ran `pnpm bench:install`.
- The Ctrl-C tests (in `bench/core/guard.postgres.test.ts` and
  `bench/data/interrupt.postgres.test.ts`) also need Bun, and are skipped
  without it and on Windows. They start the Bun binary itself, which they find by asking
  `bun` for `process.execPath`. `bun` on the PATH can be a launcher that runs
  Bun as a child process, such as a version manager's shim or a Node.js or
  shell script. Ctrl-C reaches the launcher too, and some launchers then end
  with the signal instead of Bun's exit code 130, such as a Node.js script or
  a `/bin/sh` script under dash (Ubuntu's `/bin/sh`). They need no
  particular Bun version, and none is pinned. Bun itself ignores a
  `.bun-version` file and `engines.bun` (checked with 1.4.5); only tools that
  install Bun, such as version managers, read a version file. The tests have
  passed with Bun 1.1.45, 1.2.23, 1.3.14, 1.4.0, 1.4.4 and 1.4.5 on macOS
  (arm64), and with 1.4.4 and 1.4.5 on Linux (arm64). The x86_64 Linux builds
  of 1.4.4 and 1.4.5 passed `bench/data/interrupt.postgres.test.ts`, run under
  Rosetta in an arm64 Linux VM.

## Results format v1

`bench/core/results.schema.json` (JSON Schema 2020-12) is the source of
truth; `bench/core/format.ts` mirrors it as types. A results file has:

- `schemaVersion: 1` and `suite` (`data` or `ui`).
- `target`: what was measured (`local`, `console` or `supabase`) and a label.
- `studio`: package version and git commit (`-dirty` when tracked files had
  local changes).
- `environment`: OS, CPU model and count, memory in MB (10^6 bytes), Node and
  Bun versions, PostgreSQL and browser versions when used, whether it ran in
  CI and on which runner.
- `datasets[]`: name, rows, tables, scale and source of each dataset.
- `startedAt` (ISO 8601 UTC) and `config` (warmup and measured runs).
- `metrics[]`: one entry per measurement.

Each metric has a stable dotted `id` that starts with the suite, for example
`data.page.first.rows5m`. Ids are a public contract (the dashboard and other
targets read them): renaming one is a breaking change and bumps
`schemaVersion`.

- `kind: "timing"` metrics vary from run to run. They carry every measured
  `sample` plus `median`, `p95`, `min` and `max`, in `ms`, or in `percent`
  for a share per run, for example the share of frames slower than 60 fps.
- `kind: "deterministic"` metrics (rows, bytes, query counts, buffers) should
  be the same on every run of the same code and data, so any change is a real
  change. One that belongs to a timing metric uses its id plus one segment,
  for example `data.page.first.rows5m.bytes`.
- A lower timing is better. A deterministic metric has no better direction:
  any change in it is worth a look.
- `unit` is `ms`, `bytes`, `count` or `percent`. A percent runs from 0 to
  100, not 0 to 1. `percent` was added within v1 (2026-12-17): files
  written before it still validate, but a reader written before it rejects
  files that use it, so a reader must accept every unit listed here.
- `error` marks a scenario that failed (for example a search that hit its
  timeout). Its samples are the time until it failed.
- `details` holds context, such as EXPLAIN output. Only
  `details.planNodeTypes` is compared (see CI reporting job); the rest is not.

`validateResults()` checks the schema plus the rules the schema cannot
express: `startedAt` is a real time, dataset names and metric ids are unique,
ids start with the file's suite, a metric's `dataset` names a listed dataset,
timing metrics are in ms or percent, a percent is at most 100, `min` and
`max` are the smallest and largest sample,
`median` and `p95` lie between them, and `p95` is not below the median. The
number of samples is not checked against `measuredRuns`: a suite may record
fewer, for example when a run fails. Errors name the field, for example
`/environment must NOT have additional properties: hostname`.

## Statistics

`measureRuns()` runs a scenario strictly one at a time: warmup runs first,
which are discarded, then the measured runs. `summarizeSamples()` reports the
median, the p95 (nearest rank: the smallest sample with at least 95 % of
samples at or below it) and the min and max. With fewer than 20 runs the p95
is the slowest run.

## Database guard

The harness drops and creates tables, so it refuses any database it did not
create and that is not marked disposable:

```sql
COMMENT ON DATABASE studio_bench IS 'prisma-studio-bench: disposable';
```

- Without `STUDIO_BENCH_DATABASE_URL`, `openBenchDatabase()` starts a
  throwaway PostgreSQL server from the embedded binaries: a temporary data
  folder, `127.0.0.1` only, no unix socket, a random password and
  `scram-sha-256`. It creates `studio_bench`, marks it and deletes everything
  on `close()`, also when the server has already stopped. On Ctrl-C,
  embedded-postgres's own exit hook stops the server and exits the process,
  before or during `close()`, so the folder is also deleted when the process
  exits. The folder is deleted synchronously, so that exit can't cut a delete
  short (under Bun 1.4.5, two overlapping recursive deletes can both return
  and leave the folder). While initdb runs,
  `os.tmpdir()` (`TMPDIR`, and `TEMP`/`TMP` for Windows) points at that
  folder, so initdb's password file stays in it; two servers starting at
  once take turns for that step.
- With `STUDIO_BENCH_DATABASE_URL`, that database is used only if it carries
  the comment above. A value that is set but empty (or only whitespace) is
  refused rather than treated as unset, because it is often a secret that
  didn't resolve, and a throwaway server would hide that. `openBenchDatabase()` reads the URL only from the
  environment, never from the command line, so it stays out of shell
  history and process lists. Before connecting it refuses a URL that is not
  `postgres://` or `postgresql://`, names no host, several hosts (also
  written as `%2C`, which postgres.js decodes) or no database, sets the
  database with `?database=` or `?dbname=`, has a host, user name or
  password that is not valid percent-encoding, or has a password shorter
  than 12 characters (see Secrets). A URL without a password uses
  `PGPASSWORD`, as postgres.js does; the harness writes it into the URL it
  hands on, so every client uses the password it checked. A failed
  connection says why, for example `password authentication failed`,
  without the password.
- `postgres`, `template0` and `template1` are refused even when marked.
- The guard checks the database the connection actually reached
  (`current_database()`), not the name in the URL.

## Secrets

The harness keeps the database password out of results files, logs and
printed errors:

- `redactSecrets()` removes the known password of the database in use
  wherever it appears, plus these shapes of other credentials: the user and
  password in URLs, assignments whose name ends in a secret word
  (`password=`, `PGPASSWORD=`, `GITHUB_TOKEN:`, `"dbPassword": "..."`) and
  bearer tokens. A quoted assignment value runs to its closing quote, past
  escaped quotes and line breaks escaped with a backslash; an unquoted one
  ends at the next space, `&`, `;`, `,` or quote. Outside JSON fields,
  text attached to a quoted value, such as `::text`, goes with it.
  `redactDeep()` also replaces the values of keys such as
  `password`, `accessToken` or `serviceRoleKey`.
- Both also remove common credential formats (`CREDENTIAL_FORMAT` in
  `bench/core/redact.ts`), and the values of environment variables whose
  names end in a secret word, as written or as `encodeURIComponent()`
  encodes them. Values shorter than 12 characters stay, because they would
  also match ordinary text, and so do `PWD` and `OLDPWD`, which are folders.
- Because the known password is matched anywhere, a database the harness did
  not start needs a password of at least 12 characters. A short one, such
  as `postgres`, would also match ordinary text such as field names, and
  corrupt the results.
- `writeResults()` redacts the whole results object, validates it, and
  refuses to write if the known password, one of those environment values
  or a common credential format is still present anywhere, keys included,
  as written or as JSON escapes it. Its validation errors are redacted too.
- Other credentials are only caught in the shapes above. Don't put them in
  labels or details.

Each run writes `bench-results/<suite>-<UTC timestamp>.json`, adding `-2`,
`-3` and so on when a run of the same second already wrote that name, so
no file is ever overwritten. `bench-results/` is ignored by git.

## Summary

`formatSummary()` prints one row per timing metric with its median, p95, min
and max, and the medians of its deterministic metrics as extra columns (or
their errors). A deterministic metric without a timing metric gets a row of
its own. Units
are metric: ms, B/kB/MB/GB (powers of 1,000) and counts. It does not redact:
print the summary through `redactSecrets()`.

## Query benchmark (`pnpm bench:data`)

Times the queries Studio sends for a table, with no browser, against a real
PostgreSQL server. Code: `bench/datasets` (seeding) and `bench/data`
(scenarios, measuring, the runner).

```sh
pnpm bench:data                  # full size, embedded PostgreSQL 17
pnpm bench:data --scale 0.01     # CI size
pnpm bench:data --only rows5m    # only time scenario ids containing "rows5m"
```

To run on your own PostgreSQL server instead of the throwaway one, for
example a CI service container (PostgreSQL 17 or later):

```sh
psql "$ADMIN_URL" -c "create role bench login createdb password '<password>'" \
  -c "create database studio_bench owner bench" \
  -c "comment on database studio_bench is 'prisma-studio-bench: disposable'"
STUDIO_BENCH_DATABASE_URL="postgres://bench:<password>@localhost:5432/studio_bench" pnpm bench:data
```

The password must be at least 12 characters long: a common one such as
`postgres` is refused before connecting (see Secrets). The user must own the
database, to create the `tpch` schema and the tables in `public`, and needs
`CREATEDB` for the separate 1,500-table database. Set the URL in the
environment only; there is no command-line option for it. The benchmark
refuses servers older than PostgreSQL 17, which added `EXPLAIN (SERIALIZE)`.

`pnpm bench` runs every benchmark: `pnpm bench:data`, then `pnpm bench:ui`
(see Browser benchmark), each with the flags `pnpm bench` was given. It
doesn't start the browser benchmark when the query benchmark fails, and it
fails when either fails. The browser benchmark needs Playwright's Chromium,
installed once with `pnpm exec playwright install chromium`. Give
`pnpm bench` only the flags both take: `--scale` (up to 1, the browser
benchmark's largest), `--warmup`, `--runs` and `--out`. `--only` matches
scenario ids, which differ between the two, so use it with `pnpm bench:data`
or `pnpm bench:ui`. The same goes for `--help`, which only `pnpm bench:data`
takes.

`pnpm bench:data` options: `--scale` (default 1, from 0.01 to 10),
`--warmup` (default 1), `--runs` (default 5), `--only <text>`, `--out <dir>`
(default `bench-results/`). `--help` lists them. `--only` is checked before
anything starts, but it only picks the scenarios to time: every dataset is
still seeded. Below scale 0.01, TPC-H's generator repeats `partsupp` keys.
Scales above 1 have not been run; DuckDB generates the TPC-H data in memory,
so they need memory to match.

Ctrl-C stops the run and deletes the server's folder and the TPC-H CSV
export, also while the server starts or the data is generated.

### Datasets

All data is generated at run time from row numbers, so the same scale gives
the same data. Nothing generated is committed.

| Dataset | Table | Rows at scale 1 | What it stresses |
| --- | --- | --- | --- |
| `tpch-lineitem` | `tpch.lineitem` (and the other 7 TPC-H tables) | 6,001,215 | A recognised, realistic schema: composite primary key, numeric, date and text columns, foreign keys |
| `rows5m` | `public.rows_5m` | 5,000,000 | One long app-style table with a `bigint` identity key |
| `wide71` | `public.wide_71` | 100,000 | 71 columns of 10 different types |
| `largevalues` | `public.large_values` | 1,000 | ≈100 kB of text and ≈52 kB of JSON in every row |
| `tables1500` | `public.table_0001`…`table_1500` | 10 per table | 1,500 tables with foreign keys, for introspection |

The 1,500 tables live in their own database, `<main database>_many_tables`,
so they never slow the other scenarios (Studio introspects the whole
database). The harness creates and marks it on every run. If it already
exists from an earlier run, it is dropped and created again, but only when
it carries the disposable mark. Seeding checks that mark, and that the role
can create databases (CREATEDB) and owns an existing `_many_tables`
(directly or through a role it inherits from), before anything is written,
so a refusal leaves both databases as they were. It then drops and
re-creates `_many_tables` before writing to the main database. The drop
also ends any other session on `_many_tables`, and PostgreSQL refuses to
end some, such as a superuser's when the seeding role is not one; seeding
then stops with the main database as it was. The main database's name
may be at most 51 bytes, so the second name fits PostgreSQL's 63-byte
limit, and may not contain characters a URL must percent-encode, because
postgres.js does not decode the database name in a connection URL. ASCII
letters, digits, `_`, `-` and `.` are safe.

**Why TPC-H.** The standard set needs to be recognised, large, generated
deterministically at any size and free to redistribute as a generator.

- TPC-H fits: its `dbgen` generator is the reference for analytic data,
  its schema has the column types Studio renders (numeric, date, fixed and
  variable text), composite keys and foreign keys, and scale factor 1 gives
  `lineitem` 6 million rows. Its weaknesses: uniform, synthetic values,
  no JSON and no wide tables, which is why the stress sets exist.
- TPC-DS is more realistic (skew, 24 tables) but its generator is heavier
  and its schema is built for joins, not for browsing one table.
- Sample databases (Pagila, Chinook, Northwind) are recognised but have
  thousands of rows, not millions.
- Real dumps (Stack Overflow, IMDb) are realistic but are gigabyte downloads,
  carry attribution terms, and can't be scaled down for CI.
- `pgbench` tables are recognised by Postgres users but have three useful
  columns and filler.

The TPC-H data is generated by DuckDB's `tpch` extension (a port of
`dbgen`), exported to CSV and loaded with `COPY`. Because it is not an
audited TPC-H run, it is labelled "derived from TPC-H" everywhere, and no
result is a TPC-H result. DuckDB downloads the signed extension once
(about 23 MB) into `bench/node_modules/.cache/duckdb-extensions`, from
`http://extensions.duckdb.org` over plain HTTP, not HTTPS: fetching it over
HTTPS would need DuckDB's `httpfs` extension, which comes from the same
place. So the first TPC-H seeding needs HTTP access to that host, on port 80.
DuckDB checks the extension's signature when it loads it, and refuses a file
that was changed. Before the first download, seeding logs that it downloads
over plain HTTP. Without HTTP access, it stops with an error that gives a
command to download the file over HTTPS and save it where DuckDB looks for
it; DuckDB then uses it without downloading anything. A network that refuses
the connection fails at once, but one that drops the traffic keeps DuckDB
waiting for minutes before it gives up (4 minutes in a test on Linux).

### Scenarios

Each scenario makes the call the table view makes for a user action, on
Studio's real adapter: `createPostgresAdapter` over Studio's BFF client
(`createStudioBFFClient`), connected through an in-process `fetch` to a
server half that answers like Studio's hosts (`createPostgresJSExecutor`,
then `JSON.stringify([error, rows])`). So the SQL, its parameters and the
response body are exactly what Studio sends and receives, minus the
network. Requests run concurrently on a connection pool, like a host with a
pool; the repo demo runs one query at a time, so there introspection's two
parallel queries take turns. Page size is Studio's default, 25 rows; the default order is every
primary-key column ascending, as in the table view. Studio orders number
columns by `cast(column as numeric)`, which the primary-key index can't
serve, so `page.first`, `page.deep` and `sort.pk` read and sort the whole
table, as `sort.unindexed` does: the scenarios measure Studio as it is.

| Scenario | Datasets | User action |
| --- | --- | --- |
| `page.first` | all four tables | Open the table |
| `page.deep` | `tpch-lineitem`, `rows5m` | Jump to the last page |
| `sort.pk` | `tpch-lineitem`, `rows5m` | Click the first key column's sort button: that column, descending (the header replaces the default order with the clicked column) |
| `sort.unindexed` | `tpch-lineitem`, `rows5m` | Click the sort button of a column without an index (`l_shipdate`, `created_at`): that column, ascending |
| `filter` | `tpch-lineitem`, `rows5m` | Filter a column without an index |
| `search` | `tpch-lineitem`, `rows5m` | Search the table for a term |
| `introspect` | `tables1500` | Load the schema (every Studio start) |

### Metrics

For each scenario, two timing metrics in ms:

- `data.<scenario>.<dataset>`: how long Studio waited, from the adapter
  call to its result.
- `.server`: how long the server spent on the scenario's queries, also
  after Studio stopped waiting (see below). It adds up each query's time,
  so for `introspect`, whose two queries run at the same time, it can be
  longer than the wait.

And four deterministic metrics, the same on every run:

- `.rows`: rows the database returned.
- `.bytes`: size of the JSON response body the server sent back.
- `.queries`: SQL statements the scenario sent.
- `.buffers`: shared buffers (hit + read) from
  `EXPLAIN (ANALYZE, BUFFERS, SERIALIZE TEXT)` of the last measured run, so
  reading large (TOASTed) values counts too.

Three things outside the data reach the response body, and so `.bytes`:

- The session's timezone name, which introspection returns. Studio's
  connections and EXPLAIN's use UTC, whatever the server's or the
  machine's timezone, so this does not depend on where the benchmark runs.
  A `TimeZone` or `timezone` parameter in `STUDIO_BENCH_DATABASE_URL`
  replaces UTC (postgres.js sends the URL's parameters last); one set with
  `options=-c timezone=...` does not.
- The database's name, which introspection also returns. Compare
  `introspect` results from databases with the same name. The embedded
  server always uses `studio_bench`, so the 1,500 tables are in
  `studio_bench_many_tables`.
- The server's date style, for pages with timestamp columns. With an ISO
  style, which is what `initdb` sets (in any day order), or `Postgres`, the
  bytes are the same. A database set to `SQL` or `German` returns
  fewer bytes for `rows5m` and `wide71`. The harness doesn't set a date
  style, so compare results only from servers that use one of those.

The timezone doesn't change timestamps: they reach the JSON body as UTC
strings in any session timezone.

`details` keeps the request, every SQL statement with its parameters, the
plan node types, the EXPLAIN totals and the plans. EXPLAIN runs once more
after the measured runs, on a new connection for each scenario: it never
adds to a timing, and its catalog cache is always cold, so `.buffers` does
not depend on which scenarios ran before (with `--only`, for example). Plan
node types are only in `details`, because metrics are numbers.

A scenario that fails is recorded with `error` and the run continues. The
in-process transport behaves like a browser's `fetch` when Studio aborts a
request: Studio stops waiting, and the server goes on with the query. So a
search that Studio gives up on after 5 seconds is recorded with Studio's
timeout error and about 5,000 ms, which is what a user sees, while
`.server` keeps the server's full time, so a slower search still shows.
The abandoned query is marked `abandoned` in `details`, and `.rows` and
`.bytes` still count what the server returned. The harness waits for that
leftover work outside the timing, so it never slows the next run.

### Run time and disk (Mac mini M1, 16 GB, PostgreSQL 17.12)

- Scale 0.01: seeding about 9 s; the server's folder peaks at about 340 MB.
- Scale 1, three runs:
  - seeding takes about 1 minute (56 to 79 s);
  - a whole run takes 11 to 13 minutes (674 to 760 s). Most of that is
    the two searches: Studio gives up after 5 s, but the server spends 25
    to 50 s on each one, and the harness waits for it between runs;
  - the server's folder peaked at about 4.8 GB, and the TPC-H CSV export
    takes about 780 MB more while the data is generated.
- First run: `pnpm bench:install` downloads about 400 MB into
  `bench/node_modules`, and the first TPC-H seeding downloads DuckDB's
  `tpch` extension over plain HTTP (see "Datasets").

### Other databases later

The scenarios only use Studio's `Adapter` interface, so a MySQL or SQLite run
would add:

- a seeder for that database (the generators are SQL over
  `generate_series`; MySQL would use a recursive CTE or `LOAD DATA` from the
  DuckDB CSV export, SQLite a recursive CTE),
- an adapter from `data/mysql-core` or `data/sqlite-core` with the matching
  executor,
- a plan reader: MySQL 8 `EXPLAIN ANALYZE` returns a text tree and has no
  buffer counts, SQLite `EXPLAIN QUERY PLAN` has neither timings nor buffers,
  so `.buffers` would be absent there,
- a guard marker that dialect can store (MySQL and SQLite have no database
  comments; a one-row marker table would do).

Metric ids would gain the dialect, for example
`data.page.first.rows5m-mysql`, or a separate `target`.

## Benchmark targets

A target is a place where Studio runs during a browser benchmark: today the
local production build, later Console Studio or Supabase's table editor.
Each target implements `BenchTarget` in `bench/targets/types.ts`. Browser
scenarios drive the app only through the target's `TargetSession` and
`AppDriver`, so they run unchanged on every target.

### The local target

`bench/targets/local` measures what an embedder ships, never the dev demo.

1. **Build.** `pnpm build` with `CI=true`, as the publish workflow runs it
   (tsup compiles `process.env.NODE_ENV` from `CI`). The build step receives
   only the variables it needs to find and run its tools (`PATH`, `HOME` and
   the like), so settings such as `NODE_ENV` can't change its output. Then
   esbuild bundles a minimal embedder page (`bench/targets/local/client.tsx`)
   from `dist/`, minified and with React's production build. The page
   imports Studio the way an embedder does: `Studio`, `createStudioBFFClient`
   and `createPostgresAdapter`. The bundle step fails if any Studio source
   file ends up in the bundle.
   - `--skip-build` reuses `dist/` only if the benchmark built it from the
     source checked out now: the committed tree, uncommitted changes (also to
     files marked `--assume-unchanged` or `--skip-worktree`) and new files,
     all outside `bench/`. No file under `dist/` may have been edited, added
     or removed since: the build stamp records the SHA-256 of every file
     there, so an edit that keeps a file's size and modification time still
     counts, and a file rewritten with the same bytes doesn't. A plain
     `pnpm build` compiles Studio's development-only checks in, a build of
     another commit measures other code, and a partly rewritten `dist/`
     measures neither.
   - Runs share the checkout's `dist/`, so run one benchmark per checkout at
     a time. The end-to-end test below also rebuilds `dist/`.
2. **Serve.** `bench/targets/local/host.ts` serves the page and answers
   Studio's BFF requests (`query`, `sequence`, `transaction` and `sql-lint`)
   with the published postgres.js executor. Unlike the demo host, it runs
   requests concurrently and cancels a query in PostgreSQL when the browser
   abandons the request.
   - Studio's executor sends the cancel through the same connection pool
     (PRS-1738), so the host runs at most 9 requests at a time on a pool of
     10 per database and queues the rest. A queued request the browser
     abandons never runs.
   - In an abandoned `transaction` request, Studio's executor lets the
     running statement finish and only skips the ones after it (PRS-1804).
     Studio sends transactions only to save edits, which the benchmark
     scenarios never do.
   - In an abandoned `sql-lint` request, Studio's executor returns at once
     but doesn't cancel its `EXPLAIN`, which runs until it finishes or
     reaches the lint's 1-second statement timeout (PRS-1804).
   - It listens on 127.0.0.1 only. A BFF request needs the per-run token
     header from the page, a JSON content type, a `Host` header naming the
     host and a body of at most 1 MB. Anything else gets a 4xx, and a query
     error is returned in Studio's BFF answer shape, not as an HTTP error.
3. **Limits.**
   - The host speaks HTTP/1.1, so Chromium sends it at most 6 requests at a
     time. A hosted target served over HTTP/2 has no such limit; keep that
     in mind when comparing targets.
   - A client that pipelines requests on one connection and then leaves can
     still have a queued request run. Browsers don't pipeline.
   - On an abort, the host frees the request's slot as soon as the executor
     returns, before the executor releases the connection. A burst of
     aborts while the pool is full could still lose connections
     (PRS-1737). Benchmark runs stay far below the pool size.

The host's tests against real PostgreSQL run whenever `pnpm bench:install`
has run. The end-to-end test of the local target also builds the package
and starts Chromium, so it needs `STUDIO_INCLUDE_HEAVY_LOCAL_TESTS=1` and
Playwright's Chromium too, and is skipped without them. `pnpm bench:install`
doesn't install Chromium, so install it once first:

```bash
pnpm exec playwright install chromium
pnpm bench:install && STUDIO_INCLUDE_HEAVY_LOCAL_TESTS=1 pnpm vitest run --project bench bench/targets
```

### Adding a target

There is no Console or Supabase target yet. To add one:

1. Add `bench/targets/<kind>/index.ts` that returns a `BenchTarget`:
   - `kind`, and a `label` free of credentials;
   - `capabilities`: what the target can measure, for example `bundle` (only
     the local target can measure its own build);
   - `start()`, which returns a `TargetSession`.
2. In the session:
   - `newContext(browser)` creates a signed-in browser context, for example
     from a storage state.
   - `driver` drives the app. Console embeds the same Studio, so its driver
     is `createStudioDriver({ urlFor })`, with `urlFor` building Console's
     URL for a database and Studio's hash. This assumes Console keeps
     Studio's URL hash state and DOM attributes, at a Studio version close
     to the one being measured; check that when you add the target.
     Supabase needs its own `AppDriver` with its own selectors.
   - `stop()` cleans up.
3. Read credentials only from environment variables named `STUDIO_BENCH_*`,
   and add them to the run's secrets so they are redacted (see Secrets).
4. Seed the target's database with the benchmark's datasets. It must be
   marked disposable (see Database guard).
5. Scenarios that need something the target lacks declare it in
   `requires`, and the runner skips them on that target.
6. Let `bench/ui/run.ts` choose the target, with a `--target` flag once
   there is a second one.

## Browser benchmark (`pnpm bench:ui`)

The browser benchmark measures how quickly Studio's UI responds to what
people do on large databases: opening a table, turning pages, clicking
rows, moving with the arrow keys, scrolling, typing, opening a page of
large values, and the sidebar and schema visualizer with 1,500 tables. It
measures the production build that users get, on real PostgreSQL.

```bash
pnpm bench:install && pnpm exec playwright install chromium
pnpm bench:ui --scale 0.01 --only open.cold
```

`pnpm bench:install` installs the benchmark's own dependencies, and
Playwright's Chromium is installed once per machine. The first TPC-H
seeding also downloads DuckDB's `tpch` extension (see Datasets).

### Flags

| Flag | Default | What |
| --- | --- | --- |
| `--scale <n>` | `1` | Dataset scale, from 0.01 (as in CI) to 1 (full size). |
| `--runs <n>` | `5` | Measured runs per scenario, at least 1. |
| `--warmup <n>` | `1` | Runs before the measured ones, discarded. |
| `--only <text>` | every scenario | Runs the scenarios whose id contains the text. Repeat it to run more. |
| `--skip-build` | off | Reuses `dist/` instead of building, if the benchmark built it from the same source (see Benchmark targets). |
| `--out <dir>` | `bench-results` | Folder for the results file. The run checks it can write there before it starts. |
| `--headed` | off | Shows the browser window. Use it to watch a scenario, not to measure. |
| `--list` | off | Prints the scenario ids and titles, and exits. |

A wrong flag stops the run before it starts, with a message that names
the flag. The database comes only from `STUDIO_BENCH_DATABASE_URL`, never
from a flag (see Credentials).

### How a run works

1. **Open the database and start Chromium.** A missing Chromium stops the
   run here, before the slow steps.
2. **Seed.** `bench/datasets` seeds the same datasets as the query
   benchmark, in the main database and the 1,500-table database.
   `bench/ui/datasets.ts` names the tables the scenarios open.
3. **Build and serve** through the local target (see Benchmark targets).
4. **Measure.** Each scenario runs in headless Chromium at 1440×900. Every
   run gets a fresh browser context, so the browser caches nothing between
   runs. PostgreSQL and the host keep running, so their caches are warm
   after the warmup run. Warmup runs (default 1) are discarded before the
   measured runs (default 5). `bundle` takes one sample and no warmup,
   whatever the flags (and the results file's `config`) say.
   Each run has a 10-minute limit: a run that hangs, for example because
   Studio's main thread never yields, fails its scenario, its pages are
   closed, and the benchmark goes on with the next scenario.
   The page opts out of the usage event Studio sends to Prisma when it
   opens (`CHECKPOINT_DISABLE=1`, see README), so a run sends nothing to
   Prisma and no outside request lands in a measured window. The heavy
   test `bench/ui/run.postgres.test.ts` checks that no scenario's page
   contacts any host but the benchmark's.

Ctrl-C stops the run. Playwright closes Chromium and deletes its profile,
the throwaway server's exit hook stops PostgreSQL, and each then exits the
process with 130; the server's folder is deleted as the process exits (see
Database guard). Until the process exits, the runner starts no further scenario or
run and stops waiting for the one in progress. If Ctrl-C comes before the
last scenario has finished, it writes no results file: scenarios failing on
the closed browser would read like a real failed run, and a results file has
no field that marks a run as cut short. So Ctrl-C late in a long run keeps
none of the scenarios that finished (PRS-2010). Ctrl-C after the last
scenario, while the summary and results file are being written, doesn't stop
that write, so the file may still be written. By then every scenario has
finished. The runner reacts to the first Ctrl-C only; a second one does what
it would without the runner. SIGTERM is not handled yet (PRS-2014). The
heavy test `bench/ui/interrupt.postgres.test.ts` presses Ctrl-C during a
scenario; it needs Bun, Chromium and `STUDIO_INCLUDE_HEAVY_LOCAL_TESTS=1`,
and has run with Bun 1.4.5 on macOS (arm64).

### What is measured (`bench/ui/probe.ts`)

| Metric | How |
| --- | --- |
| `max-long-task`, `tbt` | A Long Tasks API observer in the page. It sees only tasks over 50 ms, so `max-long-task` is 0 when there were none. Chromium reports durations in whole milliseconds, so a 50.4 ms task reads 50. Total blocking time is the sum of each task's time over 50 ms, as in Lighthouse. A browser without the Long Tasks API fails the scenario rather than report no long tasks. |
| First paint of an element or of new text (`open.cold`, `sidebar.many-tables`, the first row's text after a page turn, `open.large-values`, `open.sidebar.*`, the schema's first node) | Checked in every animation frame. The time is taken in the first task after the frame it was first painted in, so tasks queued before that, such as React effects, count too. |
| Input latency (`row-click`, `arrow-keys`, `type.*`, scroll `step-latency`) | From the input event's `timeStamp` to the first frame painted after it (`requestAnimationFrame`, then a `MessageChannel` message). A click counts from `pointerdown`, so it includes the few milliseconds between pressing and releasing the button. A scroll step counts from the last wheel event before the scroll, so a wheel event that scrolled nothing isn't counted into the next step. Input is real: the pointer moves to its target in steps, and keys and the wheel go through Playwright. |
| Frames (continuous scroll and held key): p95 frame time, `longest-frame`, `slow-frames` | The gap between consecutive `requestAnimationFrame` timestamps, recorded only in these scenarios: from a frame that begins before the first input (the probe's `begin()` returns once that frame is recorded) through the first frame painted after the input ended (after the page has received the last keydown, or after the scroll gesture has ended), whose duration ends when the next frame begins. `slow-frames` is the percent of frames that spanned more display refreshes than fit in 16.7 ms (see Frames). |
| `main-thread` | Chrome DevTools Protocol (CDP) `Performance.getMetrics`: the change in `TaskDuration` over the measured window. |
| `data-requests`, `data-bytes`, `asset-bytes` | CDP `Network` events. A data request that failed, or that the page cancelled, counts in `data-requests` and adds no bytes. |
| `dom-nodes` | The page's element count at the end of the window. |
| `load.script` | A Chrome trace: main-thread time spent compiling and evaluating JavaScript during load. |
| `bundle.*` | The esbuild metafile: raw, gzip and brotli bytes of the JavaScript loaded at startup, plus the CSS, lazily loaded chunks, and the size of the published `dist/ui/index.js`. |

Times, and the share of slow frames, are `timing` metrics, where lower is
better. Counts and bytes are `deterministic`: any change in them is worth
a look. A scenario that fails is recorded on its main metric with `error`
set. As the results format asks, a timing metric's one sample is the time
until the scenario failed; a count or size holds a single 0. Readers check
`error` first.

Waits in the page run on animation frames. Each also has a deadline
outside the page, so a page that stops painting fails its scenario.

### Frames (`bench/ui/frames.ts`)

The continuous scroll and held-key scenarios measure what scrolling or
holding a key looks like, rather than one isolated step: whether Studio
draws a frame at every display refresh, the ~60 fps target.

- **How a frame is measured.** A frame's duration is the gap between two
  `requestAnimationFrame` timestamps in the page. That is the main thread's
  frame rate, which is what Studio's virtualised grid depends on: it renders
  the rows that scroll into view on the main thread.
- **Why not the trace's frame events.** Chrome scrolls on the compositor
  thread, which keeps presenting frames while the main thread is busy. With
  a 30 ms busy wait on every scroll event, 43 of 96 main-thread frames took
  over 16.7 ms, but the trace (`disabled-by-default-devtools.timeline.frame`)
  showed 139 begun frames and only 2 `DroppedFrame` events. The rows lagged
  behind the scroll position, and the trace didn't count it.
- **Headless frames follow the display.** Chromium paints at the host
  display's refresh rate, headless too: 72 Hz (13.9 ms) on a Mac mini with a
  72 Hz monitor, so 60 Hz is not assumed. `--disable-gpu-vsync` changes
  nothing there.
- **Why frames are rounded to whole refreshes.** A frame lasts a whole number
  of refreshes, but the timestamps vary by about ±2 ms (on an idle page at
  72 Hz, 11.9 to 15.8 ms). Compared with 16.7 ms directly, on-time frames on
  a 60 Hz display (16.7 ms ± 2 ms) would often count as slow. So each
  duration is rounded to whole refreshes of the interval measured on the
  idle page (the median gap over 40 frames, just before the input), and a
  frame is slow when it spanned more refreshes than fit in 16.7 ms: more than
  one at 60 or 72 Hz, more than two at 120 or 144 Hz. A 5 % allowance covers
  error in the measured interval: the line is 17.5 ms, not 16.7 ms, so a
  59.94 Hz display still fits one refresh and 120 Hz measured as 8.4 ms
  still fits two. With a refresh interval over 17.5 ms (below about 57 Hz),
  every frame is slow.
  `slow-frames.details` records each run's `refreshIntervalMs` and
  `refreshHz`, so a reader can see which display a run followed.
- **The p95 frame time and the longest frame are raw gaps**, not rounded:
  they include the ±2 ms of jitter.
- **They count frames, not time.** The p95 frame time and `slow-frames`
  weigh every frame alike, so a freeze is one long frame among many: 5
  frames of 150 ms among 126 on-time frames at 72 Hz give a p95 of 13.9 ms
  and 3.8 % slow, though the page drew nothing for 750 ms of 2.5 s.
  `longest-frame`, `max-long-task` and `tbt` show such a freeze.
- **Held keys repeat on a fixed clock.** Keydowns go out on a fixed
  schedule, without waiting for the page to handle the previous one, as a
  held key does. Awaiting each (Playwright waits until the page has handled
  the event) slowed the repeats from one per 33 ms to one per 60 ms under a
  30 ms busy wait, which hid the jank. Pressing a key that is already down
  sends a keydown with `repeat: true`. A benchmark process that is starved
  of CPU sends late keydowns in a burst, so
  `slow-frames.details.inputLateMs` records, per run, the most any keydown
  went out past its slot.
- **Studio skips fast repeats.** The table view ignores a repeat keydown
  within 50 ms of its last focus move (`FOCUSED_CELL_REPEAT_DELAY_MS` in
  `ActiveTableView.tsx`). A grid that keeps up with 33 ms repeats moves
  focus on about every other one, about 20 rows per key; a grid too slow
  for that moves on every repeat. So the scenario checks that the page
  received all 80 keydowns and that focus moved down 2 to 40 rows and
  right 2 to 40 columns (the press, and at least one repeat), and a faster
  grid does less work in this scenario, as it would for a person holding
  the key.
- **Continuous scrolling is one scroll gesture.** The continuous scroll
  scenarios scroll 6,000 px with CDP `Input.synthesizeScrollGesture` (wheel
  events, 2,500 px/s, no momentum). Chromium sends the wheel events itself,
  about one per frame, and merges them while the page is busy, as it does
  for a trackpad: with a 30 ms busy wait on every scroll, 70 to 80 wheel
  events reached a test page instead of 145 to 175. The call returns once
  Chromium has handled the whole gesture. In every run measured, the grid
  had reached the whole distance by then; the scenario fails if it hasn't.
  A busy page delays the gesture's end, by about its last long task (on
  the 71-column table horizontally, up to 3.4 s instead of 2.5 s), so
  `slow-frames.details.gestureMs` records how long each run's took.
- **Why not separate wheel events.** Each `page.mouse.wheel` call is its own
  scroll, so a busy page queues them. Sent about one per frame on a fixed
  clock, 150 events of 40 px over the same distance reported more slow
  frames than the gesture (vertically, 38 to 49 % against 3 to 7 %).
  Horizontally, the grid applied them 3.8 to 7.1 s after the last one
  reached the page.
- **Tests.** `bench/ui/frames.chromium.test.ts` checks, on test pages, that
  a 40 ms busy wait in every frame makes over 80 % of frames slow, that an
  idle page has under 20 % (on a display of about 57 Hz or more; below
  that every frame is slow), that held keys keep their clock while the
  page is busy and, on a page that skips fast repeats as Studio does, pass
  the scenario's checks, that Chromium merges the scroll gesture's wheel
  events while the page is busy, that a busy page shows as a longer
  gesture, that the window counts the whole frame that paints the last
  input and no frame after it, and that a grid that can't scroll the whole
  distance fails the scenario. It asserts on timing, so it runs only with
  `STUDIO_INCLUDE_HEAVY_LOCAL_TESTS=1`.

### Why Playwright and CDP rather than Lighthouse user flows

- Lighthouse's Core Web Vitals summarise a whole page or time span. The
  questions here are per interaction, for example "the longest task during
  one row click" or "the p95 of eight arrow-key moves", and those need the
  per-event numbers.
- User flows drive Chrome through Puppeteer. The scenarios would lose
  Playwright's real input (pointer moves with steps, the wheel), which the
  repo's e2e tests already rely on.
- By default, Lighthouse simulates a mid-range phone on a slow network.
  Studio is a desktop data tool, so the benchmark reports observed times
  without throttling.
- Event Timing (behind INP) rounds durations to 8 ms, which is too coarse
  for 10–50 ms interactions.
- Lighthouse adds a heavy dependency and several seconds of audit work per
  step. The benchmark keeps the Web Vitals definitions that matter (long
  tasks over 50 ms, total blocking time, input to next paint) and measures
  them directly.

### Scenarios

| Id | What |
| --- | --- |
| `bundle` | JavaScript and CSS sizes of the production build |
| `load.script` | Script compile and evaluate time on load |
| `open.cold` | Open Studio on the 5M-row table, until the frame the first rows were painted in |
| `page.next.r25`, `page.next.r500` | Page 1 → 2 → 1 on the 71-column table |
| `grid.arrow-keys.r25/r100/r500` | Eight ArrowDown and eight ArrowRight moves |
| `grid.row-click.r25/r100/r500` | Six row clicks |
| `grid.scroll-x.r500`, `grid.scroll-y.r500` | 20 wheel steps of 300 px |
| `grid.scroll-x-continuous.r500`, `grid.scroll-y-continuous.r500` | Continuous scrolling over the same 6,000 px in one scroll gesture at 2,500 px/s, about 2.4 s (see Frames) |
| `grid.arrow-keys-held.r500` | ArrowDown held for 40 keydowns, then ArrowRight for 40, repeating every 33 ms (about 30 a second, Windows' default rate). The delay before the first repeat is left out. |
| `open.large-values` | Open a page of large text and JSON values from the sidebar |
| `open.sidebar.wide71.cold`, `open.sidebar.rows5m.cold` | In a loaded Studio, open the 71-column table (coming from the 5M-row table) or the 5M-row table (coming from the 71-column table) from the sidebar for the first time, until the frame its first rows were painted in |
| `open.sidebar.wide71.warm`, `open.sidebar.rows5m.warm` | The same, but returning to a table opened earlier in the page, whose rows Studio still has cached |
| `sidebar.many-tables` | Open the 1,500-table database, until the frame the first sidebar table was painted in |
| `schema.many-tables` | Open the schema visualizer with 1,500 tables, until its nodes are laid out and the page is quiet (the first frame after its last task over 50 ms) |
| `type.cell-editor.r500` | Type 8 keys into a focused text cell on the 71-column table, 500 rows per page: the first key opens the editor (type to edit, timed as `open`), the other 7 go into it (the main metric); then Escape, untimed |
| `type.search.r500` | Type 8 keys into the table's search box on the 71-column table, 500 rows per page; then Escape, untimed |
| `type.sql-editor.rows1k` | Type 8 keys on a new line in the SQL editor while a 1,000-row result from the 5M-row table is showing (`select * … limit 1000`, nine columns) |

`open.cold` and `sidebar.many-tables` read the frame from the probe,
which watches for the first row and the first sidebar link from the start
of the page. Waiting for them after `page.goto` would add the time until
the page's load event.

The `open.sidebar.*` scenarios time the "time to first rows" people meet
most often: switching tables in a Studio that is already open.
Every run starts in a fresh browser context, so Studio's row cache starts
empty, and the order of visits sets its state:

- `cold` opens the other table by URL, then clicks this one in the
  sidebar: its rows have never been fetched.
- `warm` opens this table by URL, clicks the other one, then clicks this
  one again. Studio keeps a table's rows for 5 minutes after you leave
  the table and never marks them stale (see `Architecture/db-state.md`),
  so the return shows the cached rows.

Each scenario checks the state it claims: it fails if the cold click
fetched nothing, if the warm click sent any data request, or if the
table's first row is already in the page before the click. Cold and warm
describe Studio's cache in the page only. PostgreSQL's own caches are not
cleared between runs, so after a warmup run they are warm in both.

Before the click, the pointer rests on a grid cell, as it would for
someone working in the table, and travels from there to the sidebar link
in steps. The wait for the first row starts before the click, so rows
shown from the cache are timed from the frame they were painted in, even
when that is before the click returns. These scenarios have no budget
yet, neither for their main metric nor for long tasks.

Every scenario except `bundle` and `load.script` also records
`max-long-task`, `tbt` and `dom-nodes` over its measured window. All but
the scroll scenarios (stepped and continuous) and the held-key scenario
record `main-thread`, `data-requests` and `data-bytes` too.

The continuous scroll and held-key scenarios use the same 71-column table
and 500 rows per page as the stepped scroll and `grid.arrow-keys.r500`, so
they run under the same conditions, though they report different metrics:
their main metric is the p95 frame time.

`open.large-values` checks and times its click as the cold sidebar
scenarios do: it fails if the click fetched nothing or if the table's first
row is already in the page.

`grid.arrow-keys.*` fails unless focus moved exactly eight rows down and
eight columns right: a key press that does nothing would otherwise read as
a fast one. The held keys can only be checked against a range (see Frames).
The grid renders only the columns near the screen, so the scenarios take a
column's position from its name, which the seeder numbers.

The typing scenarios press the keys of `orders42` one at a time with
Playwright's keyboard, waiting for three quiet frames after each, as the
arrow-key scenarios do, and at least 150 ms from key to key (about 80
words a minute). Their main metric holds one input-to-next-paint time per
key; in the cell editor, the key that opens the editor is timed apart as
`open`, so opening it doesn't hide the typing (the window's long-task
metrics cover both). Work Studio defers until typing pauses for less than
150 ms, such as the SQL editor's autocomplete (100 ms), runs between keys
and shows in the long-task metrics. The window ends before work deferred
longer: the SQL draft's save (250 ms), the search's query (350 ms) and
the lint (500 ms); a key slower than such a delay lets it start inside
the window, where `data-requests` counts it. They change no data: the
cell editor is left with Escape, and the scenario fails if an edit is
staged or the cell shows a different value; the search is closed with
Escape, which drops a query that hasn't started, and the scenario waits
for one that has; the typed SQL line is never run.

### Budgets (`bench/ui/budgets.ts`)

Studio's performance goals set a floor, the slowest that is acceptable,
and a target to aim for. A budget with both puts each metric in one of
three tiers, listed below the next table. The floors and targets come
from these goals:

- **Input floor:** every click, key press and scroll step paints its
  result within 200 ms. That is the "good" threshold of Interaction to
  Next Paint (<https://web.dev/articles/inp>), which the goals apply to
  scroll steps too, though INP itself doesn't measure scrolling. The
  budget judges the p95 of the measured inputs, so one slow input in
  twenty doesn't put a metric below the floor.
- **Input target:** cell clicks, arrow keys and typing paint their result
  within about 50 ms. That is also the time the RAIL model gives a page
  to handle an input (<https://web.dev/articles/rail>), though RAIL's own
  goal for showing the response is 100 ms. Scroll steps share the
  target. The goals' 60 fps for scrolling, about 17 ms a frame, is
  stricter, and no budget checks it yet.
- **Rows:** opening a table or turning a page shows rows within a few
  hundred ms (the target, read as 300 ms) and never takes more than 1 s
  (the floor). A page turn starts with a click, but its metric times the
  rows, which wait for the database, so it gets these tiers rather than
  the input ones. `open.cold` also counts loading Studio in a fresh
  browser.

| Metrics | Statistic | Target | Floor or limit | Why |
| --- | --- | --- | --- | --- |
| row clicks, arrow keys, scroll steps | p95 | 50 ms | 200 ms | Input floor and target |
| typed keys (`type.*`, and the cell editor's `open`) | p95 | 50 ms | 200 ms | Input floor and target; the target is also Studio's typing target, about 50 ms per keystroke |
| cold open, page turns, large values | median | 300 ms | 1 s | Rows |
| `max-long-task` of grid interactions and page turns | max | none | under 50 ms | No main-thread task over 50 ms in any run (`Architecture/wide-grid-performance.md` acceptance criterion). Every reported task is over 50 ms, even one that reads 50, so any is flagged. |
| schema visualizer | median | none | 1 s | RAIL: keep a navigation within 1 s |
| sidebar | median | none | 1 s | Show first content within 1 s |

The tier is in `details.budget.tier`, and the summary table shows it in
its last column:

| `tier` | Summary | The statistic is |
| --- | --- | --- |
| `meets-target` | meets target | at or under the target |
| `over-target` | over target | over the target, and at or under the floor |
| `below-floor` | BELOW FLOOR | over the floor |

So an arrow key at 50 ms meets the target, one at 51 or 200 ms is over the
target, and one at 201 ms is below the floor. An exclusive budget, one
held strictly under its limit, is held strictly under its target too; no
budget has both today.

Every budget has a limit, `details.budget.max`, and a metric over it is
over budget (`details.budget.over: true`). In a budget with a target, the
limit is the floor: `over` is true exactly when the tier is `below-floor`,
and `details.budget.target` holds the target. A budget without a target
(long tasks, the sidebar and the schema visualizer) has no `tier`, and the
summary shows `OVER BUDGET` for a metric over it. For example, a row click
with a p95 of 62 ms has:

```json
{ "max": 200, "over": false, "reason": "…", "statistic": "p95", "target": 50, "tier": "over-target" }
```

Below the table, the summary lists the metrics over budget, marking those
below the floor, and then the metrics over the target. The run never fails
on a budget; it exits with 1 only when a scenario fails.

Long tasks stay a separate signal from the input tiers. An input's
latency ends at the first frame painted after it, while `max-long-task`
covers the whole measured window, so it also catches work after that
frame, which delays whatever the user does next.

The row tiers judge the median, so "never more than 1 s" is checked on a
typical run, not on the slowest. The sidebar and the schema visualizer show tables rather than rows, and the
goals set no target for them, so they keep a single 1 s limit. The
`open.sidebar.*` scenarios have no budget yet (see above).

Bundle sizes, `load.script`, the scroll scenarios' total main-thread time
and the frame metrics (p95 frame time, `longest-frame`, `slow-frames`)
have no budget: there is no agreed target for them, so they are meant to
be tracked against earlier runs instead: on a pull request the CI job
compares them with a run on `main` (see CI reporting job). The scroll scenarios'
per-step latency has the input floor and target. The typing scenarios'
`max-long-task` is recorded without a budget of its own: the input floor
and target apply to their per-key times.

Loading scenarios (`open.cold`, `open.large-values`, the sidebar and the
schema visualizer) have no long-task budget. Evaluating the bundle, or
laying out 1,500 tables, takes a task over 50 ms on every run, so the flag
would carry no signal. Their `max-long-task` is still recorded, and their
main metric has the row tiers or the 1 s limit.

### Limits

- **The probe runs in the page.** Its observers and frame callbacks run on
  the main thread, so they are part of `load.script` and `main-thread`.
  It looks for the first row and the first sidebar link only until both
  have appeared. After that it queries the page only while a scenario
  waits for an element or for new text.
- **A build failure shows after seeding.** The target builds Studio when
  it starts, which needs the seeded databases. At full scale, a broken
  build or a stale `dist/` with `--skip-build` is reported after the
  seeding time.
- **Every dataset is seeded**, TPC-H included, though the scenarios do not
  open TPC-H. `--only` picks scenarios, not datasets: every run seeds and
  starts the target, even when it runs only `bundle`.
- **One browser.** The benchmark measures Chromium on the machine it runs
  on, with no CPU or network throttling.
- **Frames depend on the display.** Frame metrics follow the host display's
  refresh rate (see Frames), so compare them only between runs on the same
  machine. Rounding to whole refreshes holds while the timestamps' jitter
  (about ±2 ms) stays under half a refresh, up to about 240 Hz. Frames the
  compositor draws on its own, such as the scroll offset moving while the
  main thread is busy, are not counted. A page that paints under about
  57 Hz while idle, on a slow display or with a throttled frame rate,
  counts every frame as slow; `slow-frames.details.refreshHz` shows it. A
  variable-refresh display is measured at the rate it uses for the idle
  page.
- **The frame window ends with the first frame painted after the input.**
  That frame counts whole, its rendering included, but work the last input
  leaves for frames after it, such as rendering the columns a focus move
  scrolled into view, is not counted.
- **The scroll gesture is synthetic.** Chromium generates it from CDP: it
  is not OS input, it has no momentum, and its wheel events may differ from
  a real trackpad's or mouse's. In headless Chromium 148 on macOS and on
  Linux (arm64), in both the headless shell and the new headless mode, it
  scrolled the whole distance and the call returned when it ended. The
  frame numbers here were measured on macOS.

## CI reporting job

`.github/workflows/bench.yml` runs on every pull request and every push to `main`, on an `ubuntu-24.04` runner. It installs Playwright's Chromium, then runs the benchmark's own tests (`pnpm vitest run --project bench`): the real-server tests and the browser probe's Chromium tests. `pnpm test` runs those only once `pnpm bench:install` has run and Chromium is installed, and the `ci` workflow installs neither. The heavy tests (`STUDIO_INCLUDE_HEAVY_LOCAL_TESTS=1`) stay off: they build Studio again, and the browser benchmark runs every scenario anyway. It then runs the data benchmark and the browser benchmark (`pnpm bench:ui`, which builds Studio for production) against a real PostgreSQL 17 service container, compares the results (`pnpm bench:compare`), writes the comparison to the job summary and uploads the JSON results as an artifact. The query benchmark is compared with the committed baseline, and on a pull request the browser benchmark is compared with the newest successful run on `main` (see The browser benchmark's baseline). The job takes 18 to 25 minutes, depending on the runner's CPU, 16 to 22 of them in the browser benchmark, of which the held-key scenario takes 3 to 5: its grid freezes for 22 to 30 s per run there (see Frames).

The job only reports. Nothing it flags fails it, failed scenarios included: they show as failed in the summary. It goes red only when the benchmark's tests fail, when a benchmark or the comparison can't run (for example a benchmark that writes no results, stops for a reason other than a failed scenario, or runs past its time limit), or when a results file contains the database password or a symbolic link. Some of the tests run Studio's code, so a pull request can make them fail; the benchmarks still run then, so the summary shows what changed. The browser benchmark also runs when the data benchmark failed, so one broken suite doesn't hide the other. Each of those three steps has its own time limit, 5 minutes for the tests and for the data benchmark and 30 for the browser benchmark, under the job's 45: a hung step fails on its own, and the summary and upload still run. When a results file contains the password or a link, nothing is printed or uploaded.

It runs on `pull_request`, never `pull_request_target`, with `contents: read` and `actions: read` (to download a `main` run's artifact) and no secrets, so a fork PR runs it with the same read-only token. It reports in the job summary rather than a PR comment for the same reason: a comment needs a write token. A PR controls the code that produces its own numbers, and its own copy of the workflow, so its summary is advisory.

### Reading the summary

- The first line counts what needs a look: possible regressions, deterministic changes, plan changes, failed, missing and incomparable metrics. When any of these is non-zero, the job also adds a warning to the pull request's checks.
- The table under each suite lists only the flagged metrics: baseline median, current median, the change, and the current p95. The full list is under "All metrics".
- **Plan changes and deterministic changes are the main signal.** They were identical in ten runs of one commit on five CPU models, so a difference comes from the code or the data. A Studio change that makes its queries slower usually changes the SQL it sends, so it shows up there.
- A **timing** (`kind: "timing"`) is lower-is-better and only a rough check on CI. It is flagged as a regression when its median is more than 2.4 times the baseline median (a tolerance of 140 %), and as an improvement when it is less than 1/2.4 of it, in both cases only when it moves by more than 7 ms. Three kinds of browser metric vary more and have their own tolerance, which the summary states: total blocking time (`.tbt`), the longest task (`.max-long-task`) and metrics in percent (`slow-frames`). GitHub's runners mix CPU models, and the same code can take about twice as long on one as on another, so CI timings only flag slowdowns of about 2.4 times or more. That holds when the pull request's runner is as fast as the baseline's: on a slower one a smaller slowdown is flagged, and on a faster one it takes a larger one. See "Tolerances measured on CI".
- A **deterministic** metric (`kind: "deterministic"`: rows, bytes, query counts and buffers; in the browser benchmark, bundle sizes, DOM node counts, requests and bytes) is flagged as **changed** on any difference, in either direction. Fewer bytes can be a fix and fewer rows a bug, so check that the change was intended.
- A **plan change** means the node types in a scenario's query plans (`details.planNodeTypes`, from `EXPLAIN`) differ from the baseline's, for example a `Seq Scan` where there was an `Index Scan`. It is flagged on any difference and listed under "Query plans that changed", with the node types added and removed. It is counted apart from the timing's own status, so a query can show both a regression and a plan change. A plan that only one of the two runs recorded (for example because `EXPLAIN` failed) also counts as a change.
- **Failed** means the scenario reported an error; its numbers are not compared. **Missing** means the baseline has the metric and this run doesn't. **Incomparable** means the metric's unit or kind changed. **New** means the baseline doesn't have it, or its scenario failed in the baseline run.
- The line under each suite's heading names the commit, the runner and its CPU model for both runs. Warnings above the table say when the comparison is weaker than usual: no baseline yet, or the dataset (its rows, tables, scale or source), target, CPU, PostgreSQL version, browser version or number of measured runs differs from the baseline's.
- On a pull request the job compares the query benchmark with the baseline on the base branch, so a PR that edits `bench/baselines/` still sees its numbers against the old baseline.
- A note at the top names the `main` run and commit the browser benchmark is compared with, or says why there is none.
- CI results are compared only with a CI baseline. `bench:compare` refuses to compare a local results file with a CI one, in either direction: local timings come from different hardware, so the comparison would flag noise.

When a timing is flagged, re-run the job once: shared runners vary. If it stays flagged, or anything else needs a look, find the cause before merging.

### Comparing two local runs

To measure a performance change on your own machine, run `pnpm bench:data` or `pnpm bench:ui` before and after it, then compare the two results files:

```bash
pnpm bench:compare --baseline <before.json> --current <after.json>
```

`bench:compare` compares two local files only when they come from the same environment: the same OS, CPU (model and count), memory, PostgreSQL version and, for the browser benchmark, Chromium version. Otherwise it refuses with the fields that differ. Results files don't record a host name, so two identical machines also pass. The summary is titled "Local benchmark comparison (same machine, not CI)" and names the machine. The rules are the same as on CI, and so are the default tolerances, which are set for CI's mixed runners. To use others, for every metric alike, pass `--relative` (how much slower than the baseline median a timing may get, as a fraction: `0.2` for 20 %; it may get faster by the same factor) and `--absolute` (in the metric's own unit: ms, or percentage points for a metric in percent).

A local file is never a baseline for CI: `pnpm test` fails when a file in `bench/baselines/` has `environment.ci: false`.

### The browser benchmark's baseline

The browser benchmark (`ui`) has no committed baseline on purpose. Its bundle sizes and DOM node counts change with almost every pull request that touches `ui/`, so a committed file would go stale after each such merge, and later pull requests would see changes they didn't make.

On a pull request, its baseline is the `ui` results file of the newest successful `push` run of `bench.yml` on `main` in prisma/studio. The job downloads it from that run's artifact before it runs any of the pull request's code, and passes it to `bench:compare --main-run`. That command accepts the file only when GitHub's record of the run says exactly that (event, branch, repository, workflow, conclusion), when the file passes the same validation as any results file, and when it comes from CI and from the run's commit. A pull request can't make its own run the baseline: its runs are `pull_request` runs, whatever its branch is called.

When there is no such run, its artifact has expired (90 days) or the file is damaged, the browser metrics are reported as new, the note at the top says why, and the job stays green. A push to `main` doesn't compare the browser benchmark; it only provides the next baseline.

The newest run is not always the pull request's base: a run on `main` takes about as long as one on a pull request, so right after a merge the newest successful run is of an older commit. The summary then says which commit the pull request is based on. Deterministic changes, such as bundle sizes, can come from the commits in between. Re-run the job once the run on `main` has finished to compare with that.

### Updating the baseline

The query benchmark's baseline is `bench/baselines/data.json`, committed to the repository. It always comes from a run of this workflow on GitHub Actions, never from a laptop. `pnpm test` fails when a file in `bench/baselines/` has `environment.ci: false`, and `bench:compare` refuses to compare CI results with a local baseline. Both catch a local results file copied by mistake; the field is self-reported, so it is no proof of where a file came from. Take the baseline from a push run on `main`. The first baseline came from the pull request that added the workflow, because `main` couldn't run it yet.

Update it in its own pull request when a change on `main` moved a metric on purpose (a performance fix), when a scenario is added, renamed or removed, when the CI scale or a dataset changes, or when the runner's Ubuntu release or the PostgreSQL image changes:

```bash
gh run list -R prisma/studio --workflow bench.yml --branch main --event push --status success --limit 1
gh run view <run-id> -R prisma/studio --json event,headBranch,headSha
gh run download <run-id> -R prisma/studio --dir "$(mktemp -d)"
```

Check that `gh run view` shows `"event": "push"` and `"headBranch": "main"`: a fork can name its artifacts anything, but it can't create a push run in this repository. Download the artifact before you re-run that run: a re-run removes the earlier attempt's artifact.

Copy `bench-comparison/baseline-candidate/<suite>.json` from the downloaded artifact into `bench/baselines/`. A candidate is the run's results file without `samples`, and with only `planNodeTypes` left of each metric's `details` (the queries and full `EXPLAIN` output are dropped), so the committed file stays small. That makes it a slim summary rather than a full results file: `bench:compare` reads only the fields both have (the envelope, and each metric's id, scenario, unit, kind, median, p95, error and `details.planNodeTypes`). Say in the PR which run and commit it came from, so a reviewer can download the same artifact and compare.

Why a committed file and not the latest `main` artifact: a committed baseline changes only in a reviewed pull request, so a regression that lands on `main` never becomes the new reference on its own. It needs no API call and doesn't expire with artifact retention (90 days). The cost is a manual update after an intended change.

### Tolerances measured on CI

The query benchmark was measured on 2026-12-17 from ten attempts of one run of this workflow on one commit, on `ubuntu-24.04` with PostgreSQL 17.12 at `--scale 0.01`. GitHub gave those attempts five CPU models: AMD EPYC 7763 (3 runs), AMD EPYC 9V45 (3), AMD EPYC 9V74 (2), Intel Xeon Platinum 8370C (1) and Intel Xeon 6973P-C (1). Each attempt took between 1 min 32 s and 2 min.

- The query plans and all 60 deterministic metrics were identical in every run.
- Every timing varied: its slowest median was 1.9 to 3.6 times its fastest. Most of that is the CPU model. A run is faster or slower as a whole, between 0.61 and 1.24 times the median run, and on runs with the same CPU model the largest difference was 45 %.
- The tolerance is the smallest round pair, in steps of 10 % and 1 ms, that flags none of the 45 pairs of runs against each other: **140 % and 7 ms**. 130 % flagged `data.sort.unindexed.rows5m.server`, and a 6 ms floor flagged `data.page.first.wide71`, whose median was 3.3 ms on one run and 9.7 ms on another.
- So CI timings only catch slowdowns of about 2.4 times or more. Dividing out each run's overall speed would bring the tolerance down to about 50 %, but it would also divide out a change that slows every query, such as an extra count, so `bench:compare` doesn't do it.

The browser benchmark's tolerance comes from the 11 push runs on `main` from 2026-12-18 to 2026-12-22, at `--scale 0.01` with Chromium 148.0.7778.96, on six CPU models: AMD EPYC 7763 (4 runs), AMD EPYC 9V74 (2), Intel Xeon Platinum 8573C (2), AMD EPYC 9V45 (1), Intel Xeon Platinum 8370C (1) and Intel Xeon 6973P-C (1). Studio changed a little between them, and none of those changes was meant to change its speed. Comparing each run with each other run gives 55 pairs.

- 140 % and 7 ms for every timing flags 47 of the 55 pairs, but only on `tbt` and `max-long-task` metrics. Both are 0 until a task passes Chromium's 50 ms long-task limit, so a slower CPU can take them from 0 to well over 50 ms: `ui.grid.arrow-keys.r25.max-long-task` was 0 ms on one run and 77 ms on another, and `ui.page.next.r25.tbt` 28 ms and 173 ms.
- Total blocking time (`tbt`) is flagged only past 3 times the baseline **and** 200 ms, and the longest task (`max-long-task`) past 2.4 times and 100 ms. With those, no pair is flagged. They leave some headroom: 2.9 times and 145 ms, and 2.4 times and 77 ms, are the least that flag none of these pairs. The scenarios' main timings (the time a click, a key or a page change takes) keep 140 % and 7 ms.
- A metric in **percent** is flagged when it moves by more than 40 percentage points, whatever the baseline. In the six runs that had `slow-frames` (one push run and five of the pull request that added it), `ui.grid.scroll-y-continuous.r500.slow-frames` was between 0.7 % and 34.8 %. A factor would never flag a high baseline, because a percent stops at 100. Even so, `ui.grid.arrow-keys-held.r500.slow-frames`, at 56 % to 73 %, has little or no room to be flagged as slower.
- 22 successful pull-request runs from the same days, each compared with the `main` run that was the newest at the time, flag no timing. The rule isn't immune to an unusually fast runner: when each of the 11 `main` runs is compared with each of the 22, 5 of the 242 pairs flag `ui.grid.row-click.r100.tbt`, all because of one pull-request run (118 ms, against 356 to 464 ms).
- The deterministic metrics changed only when Studio's code did. `ui.bundle.gzip` and `ui.bundle.brotli` were the same in every CI run with the same `ui.bundle`.

For a failing gate: don't fail on CI timings with these runners. A gate could fail on plan changes, deterministic changes and failed or missing metrics, which didn't vary between runs. Comparing timings precisely needs fixed hardware, such as a runner with one CPU model, or a history of runs per CPU model.

## Benchmark history

CI artifacts expire after 90 days. To compare results over longer periods,
`bench/history` records runs on `main` on the `bench-history` branch.

### Store

`bench-history` is an orphan branch: it shares no history with `main`.

- `index.json` lists every run (see below).
- `runs/<YYYY>/<MM>/<run id>-<attempt>/<suite>.json` holds each results
  file exactly as the harness wrote it. The folder is the month the run was
  recorded.
- `README.md` says what the branch is.

Read it at `https://raw.githubusercontent.com/prisma/studio/bench-history/<path>`
(any origin may fetch it), or check the branch out.

Why a branch: it needs no secret, because the workflow's own token can
write to it. It is public, and every change to it is a commit. A separate
repository or object storage would need a credential, the Actions cache
expires after 7 days, and `main` only takes reviewed pull requests.

### Index format v1

```json
{
  "schemaVersion": 1,
  "runs": [
    {
      "id": "50160215174-1",
      "commit": "1582eaabd1e760c1f48be3a2c135d172dda7a092",
      "committedAt": "2026-12-17T21:00:00.000Z",
      "branch": "main",
      "event": "schedule",
      "result": "failure",
      "reason": "The browser benchmark failed.",
      "recordedAt": "2026-12-18T03:40:00.000Z",
      "ciRun": "https://github.com/prisma/studio/actions/runs/50160215174/attempts/1",
      "files": [
        {
          "suite": "data",
          "schemaVersion": 1,
          "path": "runs/2026/12/50160215174-1/data.json",
          "bytes": 256729,
          "startedAt": "2026-12-18T03:21:34.188Z",
          "target": { "kind": "local", "label": "PostgreSQL 17.12 (...)" },
          "scale": 0.01,
          "environment": { "cpuModel": "AMD EPYC 9V45 96-Core Processor", "cpuCount": 4, "runner": "github_actions" }
        }
      ]
    }
  ]
}
```

- The results files are the source of truth. The index only points at them
  and copies the fields a reader needs to pick comparable runs, never a
  metric. `schemaVersion` at the top is the index's version; in `files[]` it
  is the file's results-format version.
- `runs` are in the order they were recorded. `id` is unique. `event` is
  `push`, `schedule` or `workflow_dispatch`.
- `result` is the benchmark job's: `success`, `failure` or `cancelled`.
  Otherwise `reason` says why in a sentence or two, and `files` may be
  empty. A scenario that failed is a metric with `error` in its file.
- `scale` is the datasets' common scale; their names, rows and seeds are in
  the results file, as are the OS and memory. Timings from different
  `environment.cpuModel` values are not comparable (see Tolerances measured
  on CI), so group by it.
- The text in `target` and `environment` comes from the results files and
  is at most 200 characters. Show it as text, never as HTML.
- Fields may be added. Removing or renaming one bumps `schemaVersion`.

### Recording

`node bench/history/cli.ts` (`bench/history/store.ts`) adds one run attempt
to a checkout of the branch: it copies the run's results files and appends
the run to `index.json`. It uses only Node's built-ins and two
dependency-free files from `bench/core`.

- It refuses, and writes nothing, when a results file:
  - was measured on another commit or with local changes;
  - wasn't written on CI;
  - isn't formatted exactly as the harness writes results files (indented
    JSON and a newline);
  - doesn't say it is results format v1, lacks `datasets`, `config` or
    `metrics`, or has an invalid environment, target, start time or dataset
    scale;
  - is over 1 MB;
  - is a link or a folder;
  - looks like it contains a credential: anything, in a key or a value,
    that `redactDeep()` in `bench/core/redact.ts` would change when it
    knows no password. That is the other credentials listed under Secrets,
    including the values of secret-named environment variables in the
    recording job, and the values of secret-named keys.
- These checks cover what the index copies and the file's overall shape,
  not the whole results schema: the harness validates each file against
  the schema, and refuses to write one that still contains a credential it
  recognizes, before it writes it (see Secrets). Recording uses neither,
  because the validator is a dependency and the password isn't known to
  the record job.
- It refuses a run whose credentials check failed but that has results
  files.
- It never replaces a file the store already holds. It writes the new
  `index.json` beside the old one and then renames it over it, so the
  index is always whole. It never writes through a file or link already
  in the place of a file it creates. If recording fails partway, it
  removes the files and folders it created, as far as it can. It then
  exits with an error: don't commit that checkout.
- Its errors are one line of fixed text, plus the name of a results file
  it refuses (names are checked first). They never quote a file's
  contents or an argument.
- Recording a run attempt again changes nothing.

### Size budget

Measured from three CI runs at scale 0.01 in December 2026:
- a run's data and ui files are 0.33 MB together (0.26 MB and 0.07 MB);
- git compresses the first run to 29 KB and each later one to about 13 KB,
  because each file is close to the one before;
- `index.json` grows by about 1.6 KB a run.

At about six runs a day, the branch adds about 28 MB a year to a clone of
the repository; CI checkouts fetch one branch and don't grow. Results files over 1 MB are refused. The budget is
1.5 GB of results files (about 60 MB compressed, two years at that rate).
Above it, recording prints a warning, and the history should be pruned.

### Backfill and prune

To backfill a run of the `bench` workflow on `main` that wasn't recorded
(artifacts are kept 90 days), check its provenance as in Updating the
baseline: `headBranch` must be `main`, and `event` `push`, `schedule` or
`workflow_dispatch`, which a fork can't create. Then record it in a checkout
of the branch. `recordedAt` is the time you record it.

```bash
gh run view <run-id> -R prisma/studio --json event,headBranch,headSha
gh api repos/prisma/studio/actions/runs/<run-id>/artifacts --jq '.artifacts[].name'
gh run view <run-id> -R prisma/studio --json jobs --jq '.jobs[] | select(.name == "bench (report only)") | .conclusion, (.steps[] | "\(.name): \(.conclusion)")'
gh run download <run-id> -R prisma/studio --name bench-results-main-<run-id>-<attempt> --dir artifact
git clone --single-branch --branch bench-history https://github.com/prisma/studio.git store
node bench/history/cli.ts --store store --results artifact/bench-results \
  --repository prisma/studio --run-id <run-id> --run-attempt <attempt> \
  --commit <headSha> --committed-at "$(git show -s --format=%cI <headSha>)" \
  --branch main --event <event> --result <bench job conclusion>
```

`<attempt>` is the one in the artifact's name: after "Re-run failed jobs",
the results keep the attempt of the bench job that produced them. Take the
result from the bench job, not the whole run. For a run that didn't
succeed, also pass `--outcome` for `tests`, `data`, `ui` and `credentials`
(for example `--outcome data=failure`), from the bench job's steps: the
real-server tests, the data benchmark, the browser benchmark and the
credentials check. The index then says why.

Then commit in `store` with `[skip ci]` in the message, so the push starts
none of the workflows that run on every push, and push to `bench-history`.

To prune, delete old run folders and their entries in `index.json` in one
commit, also with `[skip ci]`. That keeps them in git history, so clones
still carry them. To shrink clones too, a maintainer replaces the branch
with a single orphan commit of the files that remain and force-pushes it.
