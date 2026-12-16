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
| `bench/package.json` | A private package for the heavy dependencies (see below). Never published. |

Suites add their own folders next to `bench/core` and their own sections
below.

The benchmark is not part of the published package: `package.json` `files`
lists only `dist` and `NOTICE`, and nothing under `ui/`, `data/` or `lib/`
imports `bench/`.

## Heavy dependencies

Dependencies only the benchmark needs, such as `embedded-postgres` (PostgreSQL
server binaries, about 310 MB on an arm64 Mac), live in the private package
`bench/package.json` with its own lockfile, not in the root `package.json`,
so a plain `pnpm install` gets none of them.

- `pnpm bench:install` installs them into `bench/node_modules`
  (`--frozen-lockfile`, so CI and every machine get the same versions).
- `bench/core/bench-dependencies.ts` loads them at run time. When they are
  missing it throws `BenchDependenciesMissingError`, which says to run
  `pnpm bench:install`.
- Tests that need a real server (`*.postgres.test.ts` under `bench/`) are
  skipped when the dependencies are missing, so `pnpm test` works without
  them. CI does not install them, so those tests only run where someone ran
  `pnpm bench:install`.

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
  `sample` plus `median`, `p95`, `min` and `max`, always in `ms`.
- `kind: "deterministic"` metrics (rows, bytes, query counts, buffers) should
  be the same on every run of the same code and data, so any change is a real
  change. One that belongs to a timing metric uses its id plus one segment,
  for example `data.page.first.rows5m.bytes`.
- A lower timing is better. A deterministic metric has no better direction:
  any change in it is worth a look.
- `error` marks a scenario that failed (for example a search that hit its
  timeout). Its samples are the time until it failed.
- `details` holds context that is not compared, such as EXPLAIN output.

`validateResults()` checks the schema plus the rules the schema cannot
express: `startedAt` is a real time, dataset names and metric ids are unique,
ids start with the file's suite, a metric's `dataset` names a listed dataset,
timing metrics are in ms, `min` and `max` are the smallest and largest sample,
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
  the comment above. `openBenchDatabase()` reads the URL only from the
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
  ends at the next space, `&`, `;`, `,` or quote. `redactDeep()` also replaces the values of keys such as
  `password`, `accessToken` or `serviceRoleKey`.
- Because the known password is matched anywhere, a database the harness did
  not start needs a password of at least 12 characters. A short one, such
  as `postgres`, would also match ordinary text such as field names, and
  corrupt the results.
- `writeResults()` redacts the whole results object, validates it, and
  refuses to write if the known password is still present anywhere, keys
  included, as written or as JSON escapes it. Its validation errors are
  redacted too.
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
