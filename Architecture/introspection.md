# Introspection Architecture

This document is normative for Studio introspection fetching, fallback behavior, and startup failure handling.

Studio MUST treat introspection as resilient metadata loading. A failed refresh must not silently degrade into an empty-database state, and a partial metadata success must remain usable whenever table metadata is available.

## Scope

This architecture governs:

- adapter introspection result/error behavior
- React Query fetch policy for introspection
- startup failure and stale-data fallback UI
- operation-event emission for introspection

## Canonical Components

- [`ui/hooks/use-introspection.ts`](../ui/hooks/use-introspection.ts)
- [`ui/hooks/use-navigation.tsx`](../ui/hooks/use-navigation.tsx)
- [`ui/studio/Navigation.tsx`](../ui/studio/Navigation.tsx)
- [`ui/studio/Studio.tsx`](../ui/studio/Studio.tsx)
- [`data/postgres-core/adapter.ts`](../data/postgres-core/adapter.ts)
- [`data/mysql-core/adapter.ts`](../data/mysql-core/adapter.ts)
- [`data/sqlite-core/adapter.ts`](../data/sqlite-core/adapter.ts)
- [`data/database-label.ts`](../data/database-label.ts)
- [`ui/hooks/use-database-identity.ts`](../ui/hooks/use-database-identity.ts)

## Fetch Policy Contract

Introspection MUST be fetched through `use-introspection.ts` with a stable React Query entry.

The query MUST use:

- `retry: false`
- `retryOnMount: false`
- `refetchOnReconnect: false`
- `refetchOnWindowFocus: "always"`
- `staleTime: 30_000` (30s)

Automatic retry loops are forbidden for introspection because they can spam operation events, repeat expensive metadata work, and hide the real startup failure state from the user. `refetchOnWindowFocus` is not a retry loop: `refetchOnWindowFocus: "always"` refires on every window focus even while data is still fresh — React Query v5 would normally treat plain `true` as "refetch only stale queries" and skip the focus refetch while data is fresh, hence the explicit `"always"` string. Combined with the 30s `staleTime` (which throttles background refetches otherwise), a focus event in practice re-introspects at most once each time the user returns to Studio, which is the intent of the refreshable schema contract below.

## Refreshable Schema Contract

Introspection is cached but MUST be refreshable so the cell editor re-renders with the correct column type when the live DB schema drifts (e.g. a column changed from boolean to varchar after Studio loaded).

All refresh paths go through one shared mechanism in `ui/hooks/refresh-introspection.ts`:

- `INTROSPECTION_QUERY_KEY` is the single React Query key for introspection.
- `refreshIntrospection(queryClient)` invalidates the introspection cache and refetches any active observer.

Three call sites share it:

- `useIntrospection().refreshSchema` — backs the toolbar "Refresh schema" button.
- the write-error self-heal path (see Self-Heal Contract below).
- window-focus refetch (React Query built-in, enabled by `refetchOnWindowFocus: "always"` + `staleTime: 30_000`).

The "Refresh schema" button MUST be a ShadCN `Button` with a ShadCN `Tooltip`, an `aria-label`, and a loading/disabled state while refetching.

## Self-Heal Contract

When a row write (insert/update) fails with a PostgreSQL type-mismatch error, Studio MUST additionally invalidate cached introspection and trigger a refetch so the editor can re-render with the correct column type.

- Detection: `data/postgres-core/postgres-error.ts` matches SQLSTATE `42804` (`datatype_mismatch`) and `22P02` (`invalid_text_representation`) by reading the string `code` property carried on the `AdapterError` (the Postgres driver attaches the server `SqlState` there, and `createAdapterError` preserves it on the same object).
- Wiring: `ui/hooks/refresh-introspection.ts` exports `selfHealOnWriteError({ error, queryClient })`, called from the row mutation error paths in `ui/hooks/use-active-table-rows-collection.ts` (`onUpdate`) and `ui/hooks/use-active-table-insert.ts`.
- Non-swallowing: the original error MUST still be surfaced to the user (the `studio_operation_error` event and resulting toast still fire). The self-heal only additionally triggers a background introspection refetch.

## Data Fallback Contract

`useIntrospection` MUST always return a shape-compatible `data` object so navigation defaults can still be computed safely.

That fallback data is placeholder metadata only. Callers MUST use `hasResolvedIntrospection` to distinguish:

- a real successful introspection result
- placeholder fallback data returned after a failed initial load

When a refetch fails after a previous success, Studio MUST keep the last successful introspection snapshot available and surface the error separately via `errorState`.

## Startup Failure UI Contract

If introspection has not resolved successfully and the active table cannot be resolved, Studio MUST render actionable recovery UI instead of an empty-state table view.

Required behavior:

- [`ui/studio/Navigation.tsx`](../ui/studio/Navigation.tsx) MUST show an introspection failure notice with retry action.
- [`ui/studio/Studio.tsx`](../ui/studio/Studio.tsx) MUST replace the table view with a recovery panel when `view=table` cannot resolve an active table because startup introspection failed.
- The sidebar MUST NOT show `No tables found` for an unresolved startup introspection failure.

When stale introspection data exists, Studio MAY continue rendering tables, but it MUST show a warning notice that the visible schema snapshot is stale and offer retry.

## Adapter Partial-Success Contract

For PostgreSQL and MySQL introspection, table metadata is authoritative for initial usability.

If the tables query succeeds but timezone lookup fails or returns no value:

- introspection MUST still succeed
- timezone MUST fall back to `UTC`
- Studio MUST continue rendering available schemas and tables

If the tables query itself fails, introspection MUST fail.

## Event Contract

Introspection success and failure MUST emit standardized operation events through the central `onEvent` pipeline.

Failure diagnostics MUST include:

- operation name (`introspect`)
- associated SQL query when available
- adapter source on `payload.error.adapterSource` when known

`studio_launched` MUST only be emitted once per adapter lifecycle, even if introspection is manually refetched successfully multiple times.

## Column Defaults Contract

`Column.defaultValue` is the database's own default expression, as the database reports it: `pg_get_expr(adbin)` on PostgreSQL (for example `now()`, `gen_random_uuid()`, `'User'::user_role`), `information_schema.COLUMNS.COLUMN_DEFAULT` on MySQL (literals unquoted, expressions such as `uuid()`), and `pragma table_xinfo.dflt_value` on SQLite. It is display data only: inserts leave untouched columns out instead of sending the expression (see `cell-editing.md`, Insert-Row Defaults Contract), so a hostile default string can never become SQL.
Identity and serial columns are `isAutoincrement`, generated columns are `isComputed`, and `isRequired` means NOT NULL with neither a default nor database generation. Defaults that only Prisma Client applies (`cuid()`, `ulid()`, `uuid()`, `nanoid()`, `@updatedAt`) are not in the database and are not introspected.

## Testing Requirements

Changes to this subsystem MUST include tests for:

- a single initial introspection without mount-time cancellation or refetch
- failed initial introspection without automatic retry
- stale-data preservation after a failed refetch
- startup recovery UI rendering
- adapter partial-success fallback when timezone lookup fails
- single-emission behavior for `studio_launched`
- introspection refetching when the window regains focus (proves `staleTime` is the 30s throttle and `refetchOnWindowFocus: "always"` refetches even while fresh data is still cached)
- `refreshSchema` invalidating and triggering an introspection refetch
- self-heal on a Postgres type-mismatch write error (SQLSTATE `42804` / `22P02`) without swallowing the user-facing error
- `databaseName` per dialect, SQLite file-name-only output and pragma-failure tolerance
- `formatDatabaseLabel` removing passwords and `api_key` query parameters from every label
- the tab title only changing when `documentTitle` is set, leading with the database name for `host:port/database` labels, and being restored on unmount
- `formatDatabaseLabel` reducing key=value connection strings to host, port and database, and cutting plain text at the first secret or user-name key

## Connected Database Identity

Studio MUST name the database a tab is connected to without an extra round trip and without exposing credentials.

- `AdapterIntrospectResult.databaseName` is optional and comes from the database itself. PostgreSQL and MySQL read it in the existing timezone query (`current_database()`, `database()`), so it adds no query. SQLite reads `pragma_database_list` in parallel with the tables query and reduces the path to the file name in SQL, so the full path (which often contains a user name) never leaves the database host. A failed or empty name MUST NOT fail introspection.
- The database's server address (`inet_server_addr()`, `@@hostname`) MUST NOT be used: behind poolers and proxies such as Prisma Postgres and PgBouncer it is `NULL` or the pooler's address.
- Embedders MAY pass `StudioProps.databaseLabel`. It takes priority over `databaseName`, because only the embedder knows the host or the Console project and branch, and many databases share a name such as `postgres`.
- Every label passes through `formatDatabaseLabel` (`data/database-label.ts`), which is idempotent: connection URLs become `host:port/database` (or the file name) without user names, passwords, query parameters or fragments, and a JDBC URL (`jdbc:postgresql://…`) is read without its `jdbc:` prefix. A URL is shown only when it reads unambiguously: `new URL` parses it and no `@` follows its credentials (in its path, query, fragment, or later in the label). Otherwise a malformed password could be read as a host or path, so the URL and everything after it are dropped rather than guessed at, and Studio falls back to the introspected name. A URL with an `=` in its host or path is dropped as well, because it carries key=value properties there (SQL Server's `sqlserver://host;user=sa;password=…`) that may hold a password. This also drops credential-free URLs with `@` in the path (e.g. Vitess `keyspace@primary`), which is accepted. A whole-label key=value connection string (ADO.NET `Host=db;Password=…`, libpq `host=db password=…`) is reduced to `host:port/database` built from its host, port and database fields only (an allow-list: every other field is dropped, and with no host or database the label is dropped). In other plain text, the first secret is dropped together with everything after it, because its value may hold spaces, quotes or a URL and cannot be bounded safely. A secret is a `Bearer <token>` (a token holds a digit or token punctuation, or is 20+ letters, so `Bearer Analytics` is kept) or a key followed by `=` or `:`, in any case, that holds a secret or a user name. Short secret words (`pass`, `passwd`, `password`, `pw`, `pwd`, `secret(s)`, `token`, `auth`, `key`, `credential(s)`, `apikey`, `accesskey`) match only a whole part of the key split on `_`, `-` and `.` (so `access_key`, `x-api-key` and `private_key` match, but `Turkey:`, `Bypass:` and `OAuth:` do not). Long ones (`password`, `passwd`, `secret`, `token`, `credential`, `apikey`, `accesskey`, `privatekey`, `authorization`) match anywhere in the key (`sslpassword`, `client_secret`). User-name keys are `user`, `username`, `user id`, `uid` and `login`. Plain words without `=`/`:` (`Keystone prod`, `Authors DB`) are never cut by the key rule. Text is also cut at a keyless token: a JWT (the format of Prisma API keys) or a known token prefix (`sk_live_`/`sk_test_`, `ghp_`, `github_pat_`, `xoxb-`, an `AKIA…` AWS key ID), each long enough to be a real token. Labels longer than 2,000 characters (before or after normalizing) are dropped unscanned, because the cleaning is quadratic on long hostile input; 100,000 characters took about 7 seconds. Detection and display are separate:
  - **Detection** runs on a normalized copy: NFKC (full-width look-alikes become plain), every hidden character removed (`\p{Default_Ignorable_Code_Point}` and `\p{Cf}`: zero-width spaces and joiners, soft hyphens, combining grapheme joiners, variation selectors, Hangul fillers, direction controls), and control characters turned into spaces. None of them can split a key and hide a secret.
  - **Display:** when cleaning that copy removes nothing, the label is shown as written (`cleanLabelForDisplay`), so full-width text, ligatures, emoji sequences and Persian or Indic spelling stay intact. Only direction controls and hidden characters are removed, except zero-width joiners and non-joiners and variation selectors, which text needs. Control characters become spaces. When anything is cut or reduced, the cleaned normalized copy is shown instead. It is safe by construction, so no positions need mapping back through NFKC.
  - The introspected database name gets the display clean-up only, with no secret cutting.
  - Known limits: look-alikes from other scripts (Cyrillic `раssword`), accented keys (`pássword`) and tokens glued to a preceding word (`prod_eyJ…`, `prodAKIA…`) are not detected. A key that is only a generic word such as `key:` or `auth:` is cut even when harmless (`Shard key: region` gives `Shard`), which is the accepted cost. Plain-text words holding `user:password@…` and query strings are dropped. Embedders SHOULD build the label from parsed connection fields when they have them. `StudioContextProvider` applies it once at the boundary, so context, DOM and tab title only ever hold the cleaned label. Embedders SHOULD also apply it on their server so the raw URL never reaches the browser.
- `ui/hooks/use-database-identity.ts` resolves the label (embedder label, else introspected name, only after a successful introspection) and owns the optional tab title. Studio MUST NOT touch `document.title` unless the embedder passes `documentTitle`. The title leads with the part that differs between tabs, because narrow tabs cut titles from the end: a `host[:port]/database` label becomes `database · host:port · Prisma Studio` (the port stays, since local databases such as every Prisma Postgres dev database share the name `template1`), and any other label is kept as `label · Prisma Studio`. Studios that own the title are tracked on the page: the newest shows its title, and when one unmounts the next owner's title (or, after the last one, the host's original title) comes back.
- The sidebar shows the label above the schema picker: a `Database` heading in the sidebar's group-heading type (the same classes as the `Studio` and `Tables` headings), with the name as plain text underneath. A `host[:port]/database` label shows database first (`template1 · localhost:51214`), for the same reason as the tab title: the sidebar truncates from the end. A standard ShadCN `Tooltip` shows the full cleaned label (the output of `formatDatabaseLabel`, never the raw prop), the engine and the introspected name. It is not a control, because Studio cannot switch databases: it MUST NOT be a button or carry an interactive role. It is focusable (`tabIndex={0}`) only so keyboard users can open the tooltip, since a long label truncates; screen readers read the full text without focusing it. Because the table view handles Enter, F2 and arrow keys page-wide and skips events another element already handled, the label marks those keys as handled while it has focus, so pressing them there neither opens nor moves the focused cell. See [Non-Standard UI](non-standard-ui.md).

## Cell Editor Type Label

The cell editor MUST surface the DB column type Studio believes a column has (via `ui/studio/input/ColumnTypeLabel.tsx`, composed around the input by `ui/studio/input/get-input.tsx`). This makes schema drift visible to the user instead of producing a silently wrong widget. The readable type string comes from `ui/lib/datatype-display.ts` (`formatDatatypeName`), which maps internal catalog names to common SQL aliases. The label uses standard ShadCN `Tooltip` composition; no non-standard UI is introduced.
