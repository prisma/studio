# Migrations View Architecture

This document is normative for the Studio Migrations view (`view=migrations`).

The view renders the project's migration history that Prisma ORM 8 stores in the connected database. Studio does not read migration bundles from disk and does not talk to the Prisma CLI; the database ledger is the single source of truth.

## Scope

This architecture governs:

- detection of Prisma's migration ledger and Migrations navigation visibility
- loading and normalizing ledger rows from the schema that holds Prisma's own tables
- the contract snapshot diff engine
- the visual diff canvas and migration timeline list
- demo seeding of a migration history for `pnpm demo:ppg`

## Canonical Components

- [`ui/hooks/use-migrations.ts`](../ui/hooks/use-migrations.ts)
- [`ui/schema-diff/contract-diff.ts`](../ui/schema-diff/contract-diff.ts)
- [`ui/schema-diff/diff-layout.ts`](../ui/schema-diff/diff-layout.ts)
- [`ui/studio/views/migrations/MigrationsView.tsx`](../ui/studio/views/migrations/MigrationsView.tsx)
- [`ui/studio/Navigation.tsx`](../ui/studio/Navigation.tsx)
- [`demo/ppg-dev/seed-migrations.ts`](../demo/ppg-dev/seed-migrations.ts)

## Data Source

Prisma ORM records one row per applied migration in `ledger`, and each distinct contract IR once in the content-addressed store `contract`. Both tables live in the schema Prisma keeps for its own tables: `prisma` since Prisma ORM 8.0, and `prisma_contract` in the ORM 8 release candidates. A schema counts as Prisma's when it has a table or view named `ledger` with the columns `migration_hash` and `destination_core_hash` (`PRISMA_LEDGER_COLUMNS`). An application can have its own schema named `prisma`, and the ORM then leaves Prisma's tables in `prisma_contract`; such a schema, with no `ledger` table or a `ledger` without those columns, is not treated as Prisma's. Studio reads `prisma` when it counts as Prisma's and `prisma_contract` otherwise, so `prisma` wins when both hold a ledger. `readRecordedSchema` makes the same choice from `pg_catalog` (`pg_class` joined to `pg_namespace` and `pg_attribute`), counting regular tables and views like introspection does, because `to_regclass` raises an error when the role may not use a schema, which an application's own `prisma` schema can cause. `PRISMA_TABLES_SCHEMAS` in `data/prisma-tables-schema.ts` lists the two names in that order and `choosePrismaTablesSchema` applies it; the ledger queries take one of those two constants and never a name from user input. `data/prisma-tables-schema.ts` is internal: it is not a build entry, so none of it is part of the published API.

Reading `prisma_contract` is a deliberate compatibility fallback, an exception to the rule against them. Prisma ORM renames the schema the first time a command that changes the database runs with ORM 8.0, so a database last changed by an ORM 8 release candidate still has the old name, and Studio would otherwise show it no history. The fallback is removed when Studio stops supporting databases written by ORM 8 release candidates. The contract store's primary key is `core_hash`: a contract's storage hash is its identity (see the Migration System subsystem doc in the prisma/orm repository). The columns Studio consumes:

- `ledger.id` — apply order (bigserial)
- `ledger.space` — contract space (`app` for the application schema, an extension's name for its schema, `_prisma` for the Prisma contract space)
- `ledger.migration_name`, `ledger.migration_hash` — identity; the name is empty for synthesised `db init`/`db update` applies
- `ledger.origin_core_hash`, `ledger.destination_core_hash` — the contract-graph edge; both are contract identifiers that resolve into the store by hash equality
- `ledger.operations` — the executed operation envelopes, including per-step SQL and `operationClass`
- `ledger.created_at` — apply time
- `contract.contract_json` — full contract IR, LEFT JOINed twice (once per edge endpoint); null when no contract is stored under that hash

The ledger queries leave out rows whose `space` is `_prisma`. Those are the migrations of the Prisma contract space, which keeps Prisma's own tables: they are not the project's migrations, and their contracts are never stored. Rows of the application and of extensions are listed.

Both endpoint snapshots come straight from the joins. No client-side chain reconstruction exists. Rows are read through the standard `Adapter.raw` surface, so every executor (direct TCP, BFF, PGlite) works unchanged. Databases bootstrapped before the `contract` table existed are queried without the joins (detection below); the list still renders, and every migration shows the missing-contract line described below.

`parseLedgerRows` in `data/migrations.ts` normalises each row:

- **Origin.** A migration with no origin is a baseline. The ledger records that as SQL null, `''` (`db init`, `db update`), `'empty'` (`db migrate`) or `'sha256:empty'` (builds before Prisma ORM 8.0.0-rc.1, as in the demo fixture). All four become `fromHash: null`; any other value is an origin hash.
- **Contracts.** A stored contract is readable when it is an object with `domain.namespaces`, the structure the diff engine reads models and enums from. `isReadableContract` in `data/migration-contracts.ts` is the one definition: `parseLedgerRows` uses it to decide availability, and `parseContractSnapshot` uses it before reading models. An unreadable document (not JSON, not an object, or without that structure) becomes `null`, the same as a contract that is not stored. A readable contract with no models stays readable.

## Detection

`useMigrationsDetection` derives the schema and contract-table presence purely from introspection data (`detectMigrationTables` checks `introspection.schemas[schema].tables["ledger"|"contract"]` and the ledger's columns for `prisma`, then `prisma_contract`); the schema goes into every ledger query, and the contract-table flag picks the joined or join-less one. The Migrations navigation item is gated by `useHasMigrationHistory`, which additionally runs a one-row `EXISTS` probe (not a full ledger fetch — snapshots can be megabytes of jsonb): a database with no ledger table in either schema, or whose ledger holds no rows outside the `_prisma` space, hides the item. Stale `view=migrations` URLs against such a database show the view's empty state rather than breaking navigation.

## Missing Contracts

Prisma ORM stores each applied migration's destination contract only when the project's `db.ledgerContracts` setting allows it, and never for the `_prisma` space. The setting lives in the project's config, not in the database, so a database cannot say why a contract is missing: storing was off, or the contract could not be read. Studio therefore applies one rule to every migration, decided by `canShowSchemaChange` in `data/migration-contracts.ts`, an internal module:

- A migration's schema change is shown when its destination contract is available and either it is a baseline (an all-added diff) or its origin contract is available too.
- Otherwise the view keeps the migration in the list with its SQL panel (both are pure ledger data), shows no diff chips, hides the All models toggle and Schema button, and replaces the canvas with one neutral line: "This migration's contract is not available, so its schema change cannot be shown." The line gives no reason and no advice, because Studio cannot know the reason.

The view never diffs against an empty contract in place of a missing one, so a missing destination is never drawn as every model removed, and a missing origin never as every model added. The rule is decided per migration, so one migration without contracts does not hide the diffs of others. The view passes `null` for both sides when the rule says no, and `SchemaDiff` shows the `missingSnapshotsMessage` it is given, hides the Schema button and closes an open Schema panel, while the SQL panel stays available. `SchemaDiffCanvas` has no message of its own for that case, because `SchemaDiff` never renders it with both sides `null`.

Content addressing means a contract revisited by a rollback cycle is stored once, and a non-baseline origin is normally some earlier migration's destination, so with storing on both endpoints resolve.

## Diff Engine

`contract-diff.ts` is pure and UI-free:

1. `parseContractSnapshot` normalizes a contract JSON document into flat models (fields with column, native type, nullability, rendered default, enum linkage, primary-key membership; relations; index/unique signatures) and enums. Malformed documents degrade to an empty snapshot instead of throwing.
2. `diffContracts` classifies every model, field, enum, enum member, relation, and index signature as `added` / `removed` / `changed` / `unchanged`, with per-field change details (type, nullability, default) and aggregate stats.

Model-level structure comes from the contract's domain plane; storage-plane data (native types, defaults, primary keys, indexes) enriches it through each model's `storage.table` binding.

## Visual Canvas

The diff renders on a React Flow canvas (same dependency as the Schema Visualizer) with ELK auto-layout in `diff-layout.ts`. By default only touched models, their direct relation neighbors (rendered dimmed as context), and touched enums become nodes; the `All models` toggle (persisted UI state) expands to every model **and enum** in the migration's contract (unchanged ones in the dimmed context style), and a migration that touches nothing falls back to showing the full schema. Relation edges connect visible nodes, with added relations emphasized and removed relations drawn in the destructive color.

A model's status is table-anchored: only field or index changes mark it `changed`. Relation-only changes (a back-relation whose foreign key lives in the other table) keep the model `unchanged` — the added or removed relation surfaces through the emphasized edge, never through an amber card. This keeps the amber signal synonymous with "this table's DDL changed".

The canvas is a single persistent React Flow instance. Node ids are stable (`model:<name>` / `enum:<name>`), so switching migrations swaps node/edge arrays in place: surviving nodes glide to their new ELK positions via a CSS transform transition (see the `migrations-diff-canvas` rules in `ui/index.css`), entering nodes fade in, and the camera animates with `fitView({ duration: 500 })`. MUST NOT key the canvas or its wrapper by migration id — remounting is what causes the jarring full rebuild (and previously wedged exit animations).

Cards are straight rectangles with status-colored borders and fills, `+`/`−`/`~` field glyphs, and before → after pills for changed field aspects. See `non-standard-ui.md` for the approved exception.

Selection state lives in the `migration` URL parameter (nuqs), so a specific migration diff is shareable.

The per-migration header (title, hash edge, diff-stat chips, view controls) floats over the top edge of the canvas as a translucent backdrop-blurred bar, so the canvas owns the full height of the content pane.

## Detail Panels

Two mutually exclusive collapsible panels sit under the canvas in a shared container whose height is user-resizable from a drag handle on its top edge (pointer drag plus ArrowUp/ArrowDown, clamped 120–640px, persisted UI state):

- **SQL** renders the ledger row's operation envelopes verbatim — labels, operation classes, and executed statements.
- **Schema** renders a Prisma-schema-style diff. `psl-schema.ts` projects each contract snapshot into PSL-shaped text (model/enum blocks, mapped field types, defaults, relations, `@@index`/`@@unique`/`@@map`) and diffs the two texts line-by-line with the `diff` (jsdiff) package, collapsing long unchanged runs. The projection favors diff stability (fixed field ordering, no column alignment padding) over exact `prisma format` output. jsdiff was chosen over `@pierre/diffs` because the latter hard-depends on shiki, which is too heavy for the published bundle; the renderer is isolated in `SchemaDiffSchemaPanel` (`ui/schema-diff/SchemaDiffDetails.tsx`) so it can be swapped.

## Embedding the migration UI

`@prisma/studio-core/ui/schema-diff` exports `SchemaDiff`. It receives recorded
`before` and `after` contracts as props and does not use Studio context, URL
state, adapters, or database credentials. Studio keeps history selection and
persisted preferences in `MigrationsView`; Console and MCP hosts supply their
own authorized data. All three callers use the same canvas and detail panels.

Import `@prisma/studio-core/ui/index.css` once. The component defaults to a
scoped `.ps` root; Studio sets `scoped={false}` within its existing root.
`mode="schema"` shows the full recorded schema without model status badges.
`mode="diff"` compares two snapshots. Omitting `operations` hides SQL, because a branch comparison does
not represent one executed migration. A constrained parent must provide a
height so the canvas can measure its viewport.

`@prisma/studio-core/data/migrations` exports `readRecordedSchema(executor)`.
The reader requires a PostgreSQL executor.
It probes both schemas for the tables in one `pg_catalog` query, picks the schema by the same rule as the Migrations view, and reads the newest `app` ledger destination with its stored contract in a bounded query. It never reads an extension's or `_prisma`'s migration. It reads the ledger before it looks at the contract table, so the statuses are: `no-ledger` (no Prisma ledger), `empty` (no `app` migration, even when the contract table is missing), `no-contract-store` (an `app` migration but no contract table), `missing-snapshot` (the newest `app` migration's destination contract is missing or unreadable, by the readability rule above) and `available`. The reader never substitutes
an older snapshot and does not introspect or mutate the live schema. The host
must authorize the database before supplying an executor and authorize both
databases when comparing branches.

`@prisma/studio-core/ui/schema-diff/app` exports `schemaDiffAppHtml`, built as
one self-contained MCP Apps HTML resource. The official Apps SDK connects to
the host, receives `structuredContent.schema` as a `SchemaComparison`, and
updates the theme from host context. New inputs clear stale results; failed or
cancelled requests show a status message. The resource needs no network access
or database credentials. The MCP server declares its resource URI, HTML MIME
type, and CSP; a production ChatGPT plugin also supplies its unique UI origin.
After `pnpm build`, `node demo/schema-app/server.mjs` serves a sandboxed host at
`http://localhost:4320` for branch, main, missing-snapshot, and theme checks.

## Demo Seeding

`seed-migrations.ts` replays a fixture captured from the `migrations-showcase` example in the prisma/orm repository (`demo/ppg-dev/fixtures/prisma-contract-migrations.json`): it recreates the `prisma` schema (signatures, ledger, and the hash-keyed contract store), upserts each migration's after-state under its destination hash (`ON CONFLICT DO NOTHING` — the fixture's `contract_json_before` values are intentionally not written; origins resolve as predecessors' destinations), fills `signatures` from the fixture's `marker` rows (the fixture was captured from a release candidate), restores the ledger rows, and re-executes every operation's SQL in ledger order so the live schema matches the migration history exactly. A few showcase rows are inserted so the resulting tables are browsable.
