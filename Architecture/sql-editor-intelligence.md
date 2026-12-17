# SQL Editor Intelligence Architecture

This document is normative for SQL editor intelligence in Studio (`view=sql`): syntax highlighting, schema-aware autocomplete, and async lint diagnostics. Natural-language SQL generation is governed separately by [`Architecture/sql-ai-generation.md`](./sql-ai-generation.md).

The implementation MUST use the existing authenticated BFF transport and MUST NOT introduce an unauthenticated side channel.

## Scope

This architecture governs:

- SQL language mode and syntax highlighting
- schema-aware completions (schemas/tables/columns)
- lint diagnostics lifecycle (request, cancellation, rendering)
- reuse of SQL lint transport for advanced table-level SQL filter pills
- backend lint safety guardrails and operational limits
- keyboard execution semantics for multi-statement SQL text

## Canonical Components

- [`ui/studio/views/sql/SqlView.tsx`](../ui/studio/views/sql/SqlView.tsx)
- [`ui/studio/views/sql/sql-editor-config.ts`](../ui/studio/views/sql/sql-editor-config.ts)
- [`ui/studio/views/sql/sql-autocompletion.ts`](../ui/studio/views/sql/sql-autocompletion.ts)
- [`ui/studio/views/sql/sql-lint-source.ts`](../ui/studio/views/sql/sql-lint-source.ts)
- [`data/sql-editor-schema.ts`](../data/sql-editor-schema.ts)
- [`data/bff/bff-client.ts`](../data/bff/bff-client.ts)
- [`data/postgres-core/adapter.ts`](../data/postgres-core/adapter.ts)
- [`data/postgres-core/sql-lint.ts`](../data/postgres-core/sql-lint.ts)
- [`data/mysql-core/adapter.ts`](../data/mysql-core/adapter.ts)
- [`data/mysql-core/sql-lint.ts`](../data/mysql-core/sql-lint.ts)
- [`data/sqlite-core/adapter.ts`](../data/sqlite-core/adapter.ts)
- [`data/sqlite-core/sql-lint.ts`](../data/sqlite-core/sql-lint.ts)
- [`demo/ppg-dev/sql-lint.ts`](../demo/ppg-dev/sql-lint.ts)
- [`demo/ppg-dev/server.ts`](../demo/ppg-dev/server.ts)

## Frontend Contract

- SQL editor MUST use CodeMirror 6.
- Dialect selection MUST come from adapter capability `sqlDialect`:
  - `postgresql` -> `PostgreSQL`
  - `mysql` -> `MySQL`
  - `sqlite` -> `SQLite`
- Completions MUST be derived from introspection metadata (no ad-hoc hardcoded schema lists).
- Schema namespace normalization MUST be deterministic and versioned via `data/sql-editor-schema.ts`.
- Every completion MUST carry Studio's kind as its `type` (`SqlCompletionKind` in `sql-editor-config.ts`): `toCodeMirrorSqlNamespace` builds schemas, tables and columns as self-tagged completions (`schema`, `table`, `column`), and `createSqlKeywordCompleter(dialect)` is passed as `sql({ keywordCompletion })` so lang-sql's keywords and SQL types become `keyword` and `sql-type`. Only a dialect's client commands (MySQL and SQLite `builtin` words that are not also SQL keywords) become `builtin`; lang-sql's other "variable" words, the literals `true`, `false`, `null` and `unknown`, are keywords. lang-sql's own `"type"` is shared by schemas, tables and SQL types, so the UI MUST NOT infer a kind from it. Alias completions keep lang-sql's `constant` type and are read as `alias`.
- Namespace names MUST be inserted as lang-sql would insert them (quoted with the dialect's identifier quote unless they are plain identifiers), except that a quote inside a name MUST be doubled, which lang-sql does not do (inside an open quote lang-sql inserts the name itself, unescaped). A `.` inside a name MUST be escaped as `\.` so lang-sql does not read it as a schema separator. Name-keyed dictionaries in `sql-editor-config.ts` MUST have no prototype (`Object.create(null)`). The namespace they are built from (`createSqlEditorNamespace`) and the SQLite adapter's columns still use plain objects, so a schema, table or column named `__proto__` does not reach the editor yet (PRS-1940).
- The autocomplete list MUST be rendered by `sqlAutocompletion()` (`autocompletion({ icons: false, addToOptions })`) with basic setup's autocompletion turned off: a lucide icon per kind drawn as an SVG element, the column type as the completion `detail`, and the kind in words. It MUST NOT use CSS `content` glyphs or `data:`/`url()` images, which a host page's CSP may block.
- `Mod+Enter` (`Cmd+Enter` on macOS / `Ctrl+Enter` on Windows/Linux) MUST execute SQL.
- For multi-statement editor text, execution MUST target the top-level statement containing the cursor (not the entire document).

## Lint Lifecycle Contract

- Lint source MUST be async and debounced (`delay: 500ms`).
- Lint requests MUST run with at most one active request per editor:
  - starting a new request aborts the previous one
  - stale responses MUST be discarded via request id check
- Diagnostics MUST be clamped to document bounds before returning to CodeMirror.
  A diagnostic with `from === to` is a point and MUST stay zero-width, so
  CodeMirror draws its point marker (`.cm-lintPoint`) there; any other
  diagnostic MUST stay at least one character wide. Offsets that are not finite
  numbers count as `0`.
- Empty SQL MUST short-circuit with no lint request.
- SQL editor language configuration and lint requests MUST use the active URL
  schema as the default schema so completions and diagnostics match the schema
  selector.
- Table-level SQL filter pills MAY reuse the same adapter `sqlLint` transport, but they MUST wrap raw `WHERE` fragments in a full `SELECT ... WHERE ...` statement before linting.
- SQL filter-pill linting MUST run asynchronously in the background and MUST NOT block the initial filter apply interaction.
- Table-level SQL filter-pill lint diagnostics are advisory UI state only and MUST NOT mutate the already-applied URL filter after the pill has been saved.

## Backend Surface and Auth Contract

- Lint requests MUST flow through existing BFF request channel (`/api/query` + `procedure`) using:
  - existing `customHeaders`
  - existing `customPayload`
- Procedure name for linting is `sql-lint`.
- Lint request payloads MAY include `schema`; when present, the backend MUST
  plan unqualified identifiers against that schema.
- New SQL-editor surfaces MUST NOT bypass BFF auth propagation.
- Executor contract:
  - `Executor` MAY expose `lintSql(details, options)` as an optimized lint transport.
  - Postgres adapters MUST use executor `lintSql` when present; otherwise they MUST fall back to adapter-level `EXPLAIN (FORMAT JSON)` linting.

## Postgres Lint Safety Guardrails

`sql-lint` execution MUST enforce all of the following:

- maximum SQL length (50KB)
- one or more top-level statements
- statement allowlist:
  - `SELECT`, `WITH`, `VALUES`, `INSERT`, `UPDATE`, `DELETE`
- parse/plan only execution (`EXPLAIN (FORMAT JSON) ...`)
- transaction-local guardrails:
  - `statement_timeout = 1000ms`
  - `lock_timeout = 100ms`
  - `idle_in_transaction_session_timeout = 1000ms`
- transaction-local `search_path` when a selected schema is provided

On Postgres errors, diagnostics MUST include mapped position and SQLSTATE when available. Timeout diagnostics (`57014`) MUST be rewritten to a user-facing lint-timeout message.
For multi-statement SQL text, diagnostics MUST map statement-relative positions back to full-editor offsets.
Postgres reports a 1-based position in characters, while diagnostics use JavaScript (UTF-16) offsets, in which a character outside the Basic Multilingual Plane (most emoji) takes two units. Positions MUST be converted with `getSqlIndexFromCharacterPosition` (`data/postgres-core/sql-lint.ts`) after removing the lint prefix (`EXPLAIN (FORMAT JSON) ` or `EXPLAIN `, which are ASCII) and before adding the statement offset.
"Syntax error at end of input" (position `length + 1`) MUST become a zero-width point at the end of the statement that was linted (`getEndOfSqlRange`), not at the end of the editor text. In multi-statement SQL it therefore sits at the end of the statement that failed, and it sits before trailing whitespace but after a trailing comment, which is part of the statement. SQLite's "incomplete input", which has no position, MUST map to the same point.
Anything else that shows a lint error's location (for example a line and column) MUST take it from the diagnostic's `from`, so it agrees with the marker in the editor.
Postgres reports positions within the query it received, so lint paths MUST subtract the length of the `EXPLAIN` prefix they add (`queryPrefixLength`) before mapping.
Leading whitespace and comments are not part of a statement: the statement allowlist check and statement offsets start at the first token, and comment-only segments (such as a note after the last `;`) are not linted.
Diagnostics with a position MUST span the identifier at that position. Diagnostics inferred from a name in the error message MUST match it as a whole word outside comments and string literals (`findSqlTokenRange`), for all dialects.
That scan follows each dialect's quoting rules: Postgres dollar-quoted strings are literals, MySQL strings honour backslash escapes and MySQL double-quoted text is a string, and comment markers inside quoted identifiers (`"…"` outside MySQL, `` `…` ``) are not comments. A quoted identifier matches only as the whole name, never part of it (a longer fragment may contain whole quoted identifiers), and the fallback lookup of the last part of a qualified name also matches it after a `.`, so `"main".orders` still marks `orders`.

## Capability Fallback Rules

- `sqlEditorAutocomplete` is enabled for Postgres/MySQL/SQLite adapters.
- `sqlEditorLint` is enabled for Postgres/MySQL/SQLite adapters.
- All adapters MUST follow this resolution order:
  - use executor-provided `lintSql` when available
  - if `lintSql` is unavailable or returns unsupported-procedure/transport errors (`invalid procedure`, `not supported`, `method not allowed`, and equivalent 5xx transport failures such as `unexpected server error`), fall back to adapter-level `EXPLAIN` linting through the normal executor path
  - when fallback is triggered by a persistent transport incompatibility, adapters SHOULD stop retrying `lintSql` for the current adapter instance and continue with `EXPLAIN` fallback
- Adapter fallback SQL:
  - PostgreSQL: `EXPLAIN <statement>`
  - MySQL: `EXPLAIN <statement>`
  - SQLite: `EXPLAIN <statement>`

## Operational Constraints

- Lint traffic is high-frequency by nature; request cancellation and debounce are required, not optional.
- Lint queries MUST remain isolated from normal execution path semantics (never run with `EXPLAIN ANALYZE`).
- SQL view run/cancel flow remains independent from lint flow and must stay cancellable.
- MySQL and SQLite lint diagnostics are parser/planner best-effort and rely on engine error messages for token mapping (no position field equivalent to Postgres `Position`).

## Testing Requirements

Changes to SQL editor intelligence MUST include tests covering:

- schema namespace normalization and versioning
- BFF lint request serialization + auth payload propagation
- Postgres lint guardrail validation and error mapping
- MySQL and SQLite lint fallback diagnostics + multi-statement position mapping
- one-active-request lint cancellation behavior
- SQL view integration (run/cancel + read-only result grid) with CodeMirror present
- the completion kind of every suggestion kind on each dialect, including a table versus a SQL type, and the icon and words rendered for each kind in a real browser
