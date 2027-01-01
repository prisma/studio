# @prisma/studio-core

## 0.39.1

### Patch Changes

- a61fa61: Fix the cell editor replacing a binary value's bytes with text (PostgreSQL `bytea`, MySQL `blob`/`binary`/`varbinary`/`bit`, SQLite `BLOB`). The editor showed the value as Buffer JSON (`{"type":"Buffer","data":[0,1]}`), and saving an edit wrote that text into the column as bytes. It also wrote any hex you typed as its text, on all three databases. The editor now shows the same `\x…` hex as the grid and saves exactly the bytes typed, including in the insert row. Text that is not `\x` followed by pairs of hex digits is rejected with a message, and nothing is staged. A cleared value saves NULL (in the insert row it leaves the cell untouched); in a NOT NULL column it is rejected, and `\x` saves no bytes. Cells holding text, and empty cells of a SQLite column declared without a type or of a `bit` column, still edit as text. Pasting into a binary cell is not changed.
- 2a478ba: Fix pasting into a binary cell writing the pasted text as bytes (PostgreSQL `bytea`, MySQL `blob`/`binary`/`varbinary`, SQLite `BLOB`). Copying a binary cell puts its `\x…` hex on the clipboard, but pasting that into another binary cell staged the text, and saving stored the text's own bytes: `\x0aff` became the six bytes `5c7830616666`. A paste into a binary cell now follows the cell editor's rule: `\x` followed by pairs of hex digits is staged as exactly those bytes, and any other text is not pasted into that cell. The rest of a pasted range still applies, the same way read-only cells are skipped, and one message names the column and, when other cells were pasted, says how many rows were staged. Pasting empty text, which is what a copied NULL cell gives, works as before, and pasting into other columns is unchanged. The paste message no longer counts rows whose pasted cells already held those values, since nothing is staged for them; a paste that changes nothing shows no message.
- 590e4e0: Running a query in the SQL tab now clears the previous query's rows and timing right away, so they can't be mistaken for the output of a query that is still running, was cancelled or failed
- 61f6044: Fix table filters with an empty value on a NOT NULL column that has a default and is not a text column, such as a Postgres `interval` or `bytea` column or a SQLite `datetime` or `blob` column. `=` and `!=` with nothing typed used to fail the query with a database error, because the empty value became the SQL keyword `default`. Now the filter compares with NULL, as it already did on nullable columns: it runs and finds no rows on Postgres, SQLite and MySQL. A filter whose empty value reaches Studio from a URL or an embedder (for example on a number, timestamp or enum column with a default) also finds no rows instead of failing, and `is` / `is not` with an empty value check for NULL there. Text columns, columns without a default, and saving values are unchanged.
- 7af2680: Edit enum cells from the keyboard. In the enum cell editor the arrow keys did nothing and Enter closed the editor without picking the focused value, so changing an enum needed the mouse. Now focus starts on the cell's current value, the arrow keys (and Home/End) move between the values and pick the one they land on, and Enter stages it, the same as in other cell editors. Escape still closes without changing anything. This covers PostgreSQL enum types and MySQL `enum` columns.
- afdd6c8: In a narrow window with infinite scroll on, the table footer's "Infinite scroll" label no longer breaks onto two lines. The label now always stays on one line; when there is not enough room for the full row count, the count ends in an ellipsis and shows its exact value in a tooltip on hover, on a tap, or when reached with Tab, as long as part of the number is still visible. A count with no visible part is skipped by Tab; one that already has focus when it shrinks or fits again keeps it until you move on. This also applies with page controls showing: in a window narrow enough that the controls wrap (about 600 to 700 pixels wide), a row count that used to run past the footer's edge now ends in an ellipsis inside it.
- b712e12: With infinite scroll on, the table footer no longer shows page controls. It used to keep the page arrows, the page number with "of N", and the rows-per-page menu, all disabled, even after every row had loaded. Now it shows only the infinite scroll switch and the row count, and the page controls come back when infinite scroll is turned off. In a wide window the switch now sits before the page controls, so it stays in place when you toggle it. In a narrow window, where the footer wraps onto two lines, the page controls stay on the top line and the switch and row count on the bottom line, so the switch stays in place there too.
- 75db35d: Typing invalid JSON into a JSON cell now shows "Not valid JSON" with the reason and keeps what you typed, instead of throwing an error and doing nothing
- e0aef94: Show selection in the data grid as a quiet cyan tint instead of a grey band. Selected rows and selected cell ranges now share the same light tint of Prisma's cyan in light and dark mode, and the row under the pointer gets a fainter neutral grey than before, so a passing hover never looks stronger than a selection. Selected cells previously used a grey fill of their own, and cells of a pinned column inside a selected range showed no selection fill at all; they now show the tint too.
- f58f871: Show what each SQL autocomplete suggestion is. Suggestions used CodeMirror's letter glyphs, and tables, schemas and SQL types all showed the same `𝑡`, so a table such as `incidents` looked like the type `decimal`. Each suggestion now has a lucide icon for its kind and names it on the right (`Keyword`, `SQL type`, `Schema`, `Table`, `Column`, `Alias`, or `Command` for the MySQL and SQLite command-line client words), and column suggestions also show the column's type as the grid header names it. The icons are inline SVG in one muted colour, matching Prisma Console's icon set, and need no CSS images. This applies to PostgreSQL, MySQL and SQLite. A table or schema whose name contains a `.` (such as `events.2024`) is now suggested as one name instead of being split into a schema and a table. When a name containing the identifier quote (such as `say"hi`) is picked outside quotes, it is now inserted with the quote doubled, so the SQL is valid.

## 0.39.0

### Minor Changes

- 3c9d86c: Show which database Studio is connected to. The sidebar names the database under a `Database` heading above the schema picker, using the name the database reports (`current_database()`, `database()` or the SQLite file name) or a `databaseLabel` passed by the embedding host. A new `formatDatabaseLabel` helper strips credentials from labels: connection URLs and key=value connection strings become `host:port/database`, and other text is cut at the first secret (a password, secret, token, auth, key, credentials or API key field, a user name, a `Bearer` token, or a keyless token such as a JWT), found even when hidden with invisible or look-alike characters; labels without secrets are shown as written, and labels over 2,000 characters are dropped. An opt-in `documentTitle` prop puts the database in the browser tab title, database name first (`template1 · localhost:51214 · Prisma Studio`).
- f547144: Add optional `allowedViews`, `chrome`, and `onLocationChange` props to `Studio` so embedded hosts can restrict reachable views, hide host-owned chrome (sidebar navigation, inset card framing, command palette, table heading, column type/badge metadata, schema refresh), and observe resolved location changes without breaking existing defaults.
- 0dc3dd5: Tab and Shift+Tab now move the grid's focused cell one column right or left when no cell editor is open, like a spreadsheet, wrapping to the next or previous row. Before, Tab moved keyboard focus out of the grid to the column headers or toolbar. Tab is only taken while the grid itself has keyboard focus and no rows or cells are selected; in the search box, filters, dialogs, column headers and toolbar, or with a selection, it works as before. Tab past the very last cell (Shift+Tab before the very first) moves focus out of the grid.
- 486b37f: Add the Temporal workbench. When the host passes a `temporalUrl`, Studio shows a Temporal service with screens for Workflow Types, Workflows, one run with its Event History, Attention, Schedules, Task Queues, Workers, and Cluster & Shards. It works against a standard Temporal server and against slate-temporal-next, and hides what a server does not support.

### Patch Changes

- 6d77104: Keep whole numbers above 2^53 exact in numeric filters and pastes. A filter such as `id = 9007199254740993` on a bigint column used to be rounded to `9007199254740992`, showing a different row, and the largest bigint (`9223372036854775807`) failed with "out of range". A whole number written as plain digits, optionally signed, now keeps its typed digits in the query and in the URL on PostgreSQL, MySQL and SQLite, and pasting one into a numeric cell sends those digits too. Two limits remain: other notations such as `9007199254740993.0` or `9.007199254740993e15` are still rounded, and floating-point columns (such as PostgreSQL `double precision` or SQLite `REAL`) still hold and match the rounded value.
- c892ebd: Show binary columns (PostgreSQL `bytea`, MySQL/MariaDB `blob`/`binary`/`varbinary`, SQLite `BLOB`) as `\x`-prefixed hex instead of `[object Object]` or Buffer JSON, in table cells, clipboard copies and CSV/Markdown selection exports.
- fd73c46: Copying an empty or NULL cell now puts an empty value on the clipboard, like a spreadsheet. Before, Cmd/Ctrl+C on such a cell, on selected rows whose cells were all empty, or `copy as` csv of one empty cell was skipped, so the clipboard kept whatever was copied earlier and the next paste silently used a stale value. Copy still leaves the clipboard alone when there is nothing to copy: a selection whose rows are gone, or keyboard focus on another control such as a toolbar button, where the grid no longer copies its focused cell.
- 537cf28: Make selected rows easy to see in dark mode, in the table view and in SQL results. The selected-row tint was weaker than the hover tint, so a selected row looked darker than the row under the pointer and only 1.17:1 against unselected rows. Its contrast is now 1.51:1 against unselected rows and 1.18:1 against a hovered row, in line with light mode, whose tint is unchanged. In both modes, a selected row's pinned cells (the row-selection tick and any pinned column) now keep the selected tint while the pointer is over the row, instead of switching to the hover tint. Hosts that set their own `--primary` can override the new `--studio-row-selected-background` token.
- fa541c7: Dates and timestamps are now saved exactly as typed (PRS-1212). Studio no longer shifts them by the timezone of the machine running Studio, and no longer rolls an impossible date such as `2026-02-30` over to 2 March. The date cell editor never guesses: it accepts year-month-day (`2026-03-04`), refuses ambiguous input such as `04/03/2026` with both possible spellings, and asks for an offset on `timestamptz` values. It stays quiet while you type and shows a one-line reason only when you try to save a value that can't be saved.
- 5004398: Show PostgreSQL user-defined types, such as Prisma enums, with their original casing in the cell editor's type label. Editing a column of type `"OrderStatus"` showed `type: orderstatus` while the column header and schema visualizer showed `OrderStatus`; the editor now shows `type: OrderStatus` (and `type: OrderStatus[] (array)` for arrays). Native types still show in lowercase as before, as do all MySQL and SQLite types.
- 81d016c: A text filter with an empty value now matches: `=` with nothing typed finds rows whose text is empty, and `!=` finds rows with non-empty text, on PostgreSQL, MySQL and SQLite. The filter used to compare the column against NULL and find nothing, or, on a NOT NULL column with a default, failed the query with an error.
- 38f00b2: Show PostgreSQL user-defined types, such as Prisma enums, with their original casing in table column headers. A column of type `"OrderStatus"` read `orderstatus` in the header while the schema visualizer showed `OrderStatus`; the header now shows `OrderStatus` (and `OrderStatus[]` for arrays). Native types and MySQL and SQLite headers still show in lowercase as before.
- 7ec0701: Let the database apply its own defaults when inserting rows. Untouched columns are left out of the INSERT instead of being saved as `""`, `0`, `false` or a 1970 date, and the insert row shows `(default) <expression>`, `NULL` or `(required)`. An explicit empty string or NULL ("Set to NULL or empty string" in the cell editor, also reachable with the down arrow) is stored as chosen, and clearing what you typed returns the cell to the default. SQLite no longer writes NULL over defaults when new rows touch different columns, and on MySQL, when one of several new rows is rejected, none of them is written (on connections that support transactions). With a custom SQLite executor that has no `executeTransaction`, a save of new rows that needs several statements is refused before anything is written. `AdapterError` has a new optional `committed` flag for a write that is stored even though the operation reports an error (MySQL sets it when new rows were saved but reading them back failed); the table view then treats those rows as saved instead of keeping them staged.
- 83fa801: `formatDatabaseLabel` no longer shows a password from a URL that carries key=value properties in its host or path, such as SQL Server's `sqlserver://host;user=sa;password=…`. Such a URL is now dropped, so Studio falls back to the name the database reports. JDBC URLs are also read without their `jdbc:` prefix: `jdbc:postgresql://db.example.com:5432/app` becomes `db.example.com:5432/app` instead of `jdbc:db.example.com:5432/app`.
- 4415f04: Show a migration whose contract is not available simply and consistently in the Migrations view. Prisma ORM 8 stores contracts only when the project's `db.ledgerContracts` setting allows it, and the database cannot say why one is missing. A migration whose destination contract is missing or unreadable, or whose origin contract is missing when it is not a baseline, now keeps its place in the list and its SQL, and shows "This migration's contract is not available, so its schema change cannot be shown." in place of the diff. Before, a missing destination was drawn as every model removed, and a missing origin as every model added. An open Schema panel closes when you select such a migration; the SQL panel stays available. A first migration that `db migrate` records with the origin `empty` is now shown as a baseline. The Prisma contract space's own migrations (`_prisma`) are no longer listed, and a ledger that holds only them shows no Migrations item. User-facing text no longer says "Prisma Next". `readRecordedSchema` now treats an unreadable destination contract as `missing-snapshot`, and reports `empty`, not `no-contract-store`, when the ledger has no `app` migration. For `no-contract-store` it now also returns the newest `app` migration's `coreHash` and `appliedAt`, which were always `null` before.
- 4f8d504: Keep line breaks when editing text. Text cells now edit in a multi-line box that grows with its content and then scrolls, instead of a single-line input that silently removed every line break on save. `Enter` saves, `Shift+Enter` adds a line, line breaks you didn't touch keep their stored style (including `\r\n`; in a value that mixes styles, a very large edit can write some as `\n`), and an unchanged value is never written back. The `Enter` that confirms an input-method composition (for example Japanese input) no longer saves the edit, while `Enter` on Android keyboards that report every key as an input-method key still saves. Typing stays quick in long values.
- 4a15db3: Quote column names correctly in MySQL queries, so tables whose column names contain punctuation can be browsed, searched, filtered and edited. Before, some of these tables failed to load or save with a MySQL syntax error. The MySQL executor (`@prisma/studio-core/data/mysql2`) now fills query parameters itself, escaping each value with the pool's own `format()`, and sends the finished statement.

  For statements passed to the executor directly, placeholders are now found only outside quoted names, strings and comments. These things change:
  - A `?` inside a double-quoted string or after a `#` comment is no longer filled.
  - `--` starts a comment only when whitespace or a control character follows.
  - An object value is always sent as a string, also right after `SET`.
  - A pool's custom `queryFormat` receives the finished statement with an empty parameter list.

- ca9b2e9: Editing a decimal or big integer cell no longer loses precision: the numeric editor staged values through `Number`, a 64-bit float, so typing `12345678901234.123456` into a `numeric(30,6)` column saved `...123000`, unbounded `numeric` columns rounded to ~17 significant digits (`12345678901234567890` became `12345678901234567000`), and integers above 2^53 changed value. The validated text is now staged as-is and the database applies the column's own scale, so what you type is what gets saved. Validation now accepts only finite decimal literals (hex-style forms like `0x1F` no longer slip through as text), drafts that denote an integer are normalized to plain digits (`1e3` becomes `1000`, `1000.0` becomes `1000`) so integer columns keep saving them, and retyping the displayed value over a staged cell clears the staged change instead of leaving a no-op rewrite behind. Editing a MySQL `YEAR` cell to zero saves year `0000` again instead of 2000 (the zero draft is submitted as a number, which MySQL's two-digit-year rule would have misread as 2000 if sent as the text `0`), and SQLite tables keep rows holding exact integers beyond ±2^53 readable — those cells read back as strings with their exact digits instead of failing with an out-of-range read error.
- 389635b: Numeric cell editors now reject non-numeric text with a short validation message instead of writing it: before, typing text into a number column either saved NULL (typed characters became NaN, which reached the database as NULL) or passed the raw text to the database. The editor stays open, stages nothing and keeps its focus until the value is a valid finite number, so whitespace-only drafts no longer save 0 and out-of-range drafts such as `1e999` no longer save NULL. Pressing Escape still cancels the edit.
- 3e1616a: Pasting after clicking another cell now goes into that cell, not into the range you had selected before. A plain click outside a range clears it as the mouse button goes down, and with nothing selected, pasting a single value goes into the focused cell, provided the grid has keyboard focus and the cell is on screen and can be written to (PRS-1263).
- 67196f9: Show `NaN`, `Infinity` and `-Infinity` in PostgreSQL `real` and `double precision` columns instead of NULL. These values used to reach the browser as `null`, so the table view and the SQL view showed them exactly like a missing value, and the cell editor opened empty. The `postgres.js` executor now returns them as their Postgres text (`"NaN"`, `"Infinity"`, `"-Infinity"`), the same way `numeric` values already arrive. Finite values are still returned as numbers. Editing a row whose primary key is one of these values used to fail with "Update failed" and now saves. Pasting `Infinity` or `-Infinity` (or text such as `1e999`) into a numeric cell now stages that text instead of a number that the request turned into NULL, so copying such a cell and pasting it back keeps the value. The same pasted text used to save NULL on every database; now MySQL rejects `Infinity` in a `DOUBLE` column with "Incorrect DOUBLE value", and SQLite stores `Infinity` in a `REAL` column as text (while `1e999` is stored as a real infinity). `numeric` columns were not affected. SQLite and the PGlite executor are not changed by this fix. The executor changes the parsers of the `postgres` client it is given, so a host that shares that client with its own queries also receives these three values as text, as it already did for infinite dates and timestamps.
- 3fd37e1: Connect to PostgreSQL when the connection string contains `uselibpqcompat`, for example `?sslmode=require&uselibpqcompat=true`. Before, the server refused the connection with `unrecognized configuration parameter "uselibpqcompat"`. `createPostgresJSConnectionConfig` now removes the parameter. With `uselibpqcompat=true`, `sslmode` keeps the meaning Studio already uses (`require` encrypts without verifying the server certificate unless `sslrootcert` is given, which makes it check the chain as `verify-ca` does; `verify-full` verifies the certificate and the host name). With any other value, Studio follows node-postgres: every `sslmode` except `disable`, and SSL file parameters without `sslmode`, verify the certificate and the host name (PRS-1468).

  These changes also apply to connection strings without `uselibpqcompat`:
  - `sslmode=verify-ca` with client certificate parameters (`sslcert`, `sslkey` or `sslpassword`) but no `sslrootcert` now checks the server's host name as well as its certificate chain, as `sslmode=verify-ca` without them already did. With `sslrootcert`, `verify-ca` still checks the chain only.
  - `ssl`, `sslmode`, `sslrootcert`, `sslcert`, `sslkey`, `sslpassword` and `uselibpqcompat` written after a `#` are refused with an error. postgres.js reads everything after `#` as the URL fragment and ignores it. Write a `#` inside a value as `%23`. Before, they were read when SSL file parameters were present, and ignored otherwise.
  - A connection string with SSL file parameters is now read the way postgres.js reads every connection string: spaces and control characters around it are trimmed, tabs and newlines inside it are removed, and a fragment no longer ends up in the last value.

- d3f7400: The save confirmation now says what will be written in plain words, counting new and changed rows separately: "Insert 1 new row into the database?", "Update 2 rows in the database?" or "Insert 1 row and update 2 rows in the database?". Before, it described every save, including brand-new rows, as "Commit N updated rows" (PRS-1388).
- 47818d5: Shift+Tab in a cell editor now saves the edit and moves back to the previous editable cell, wrapping to the last editable cell of the row above, like a spreadsheet. Before, it moved forward to the next cell, the same as Tab (PRS-1383). On tables wider than the screen, Tab and Shift+Tab now also scroll the next editor into view when they wrap to the far end of a row; before, the editor opened off screen and the grid stopped responding to the keyboard.
- 7f75e67: Sort the table view by a column whose name contains a space, such as `first name`. Clicking the sort button on such a column used to fail with "Invalid order by direction: name" and show an empty grid, on MySQL and SQLite for every column type and on PostgreSQL for every non-numeric column. The sort now names the column as a single quoted identifier, so the rows come back in order, also while searching the table.
- 7938b08: Mark SQL lint errors in the right place in two cases that used to be off.
  - An unfinished statement, such as `select * from ` or `select * from task where`, is now marked with a small point where the statement ends: right after its last word, or after a trailing comment. Before, Postgres underlined the last character of the statement and SQLite ("incomplete input") underlined the first character of the query.
  - On Postgres, an emoji (or any other character outside the Basic Multilingual Plane) earlier in the query no longer moves the underline one place to the left per emoji.

  Other differences from before:
  - On every database, any zero-width lint diagnostic now shows as a point instead of a one-character underline. A query that holds only a comment shows its "Type a SQL statement to lint." note as a grey point at the start instead of a grey underline on the first character.
  - A Postgres error position past the end of the statement is marked at the end instead of on the last character, and a position too large to count exactly (above 2^53) is treated as having no position.
  - On every database, lint diagnostics whose offsets are not numbers are placed at the start of the query instead of making that lint run fail.

  Mid-statement errors, multi-line queries, leading comments, errors in a later statement, and characters such as `é` or `日本語` are marked as before. MySQL's own error mapping is unchanged, so an unfinished MySQL statement is still marked on its first character.

- f004cbb: Open a new SQL tab with an empty editor and the `Write SQL...` placeholder. It used to open prefilled with the incomplete `select * from `, so the linter marked a syntax error before you had typed anything. Empty SQL is never sent to the linter, so this holds for PostgreSQL, MySQL and SQLite. Because the editor starts empty, Run SQL and `Cmd/Ctrl+Enter` do nothing until you type a query; before, they ran `select * from` and showed the database's syntax error. A saved SQL draft from an earlier visit still opens as before.
- 3e09478: SQL editor runs now finish and show results when Studio is rendered under `React.StrictMode`, for example an embedded Studio in a Next.js dev server. Before this fix, every run stayed stuck on "Cancel".
- e71c124: Show SQLite columns' declared types (`datetime`, `varchar(255)`, `boolean`) in table headers instead of their storage affinity (`numeric`, `text`). When the affinity differs, it appears in a tooltip; untyped columns still show their affinity (`blob`).

  In every dialect, the column name keeps priority over the type in narrow columns, and hovering the column name or tabbing to it shows a cut-off type in a tooltip (very long types stop after six lines). Header tooltips (key, required, computed, auto-increment, type) can now be reached with the keyboard, and the icons have accessible names.

- 30818b8: Show a table's rows when you come back to it after more than five minutes on another table or view. The grid used to say "No results found" while the footer still showed the real row count, and Studio sent no query until it was reloaded. Coming back now fetches the rows again. Coming back sooner still shows the cached page without a new query, as before.
- 3e9f6fe: Show every row of a table or view that has no primary key. The table view used to show only one row of such a table while the footer counted them all, because rows were told apart by their primary key alone. Rows without a primary key are now told apart by their values, plus a count for rows that hold the same values. All of them show, in order, on every page and with infinite scroll, and they can be selected and copied. When the table is sorted or refreshed, a row selection stays on its row as long as the row's values haven't changed. Tables with a primary key are unaffected. Rows of a table without a primary key still can't be edited or deleted: cells stay read-only, and Delete fails with a database error without changing any rows.
- fe41bbe: Show toasts in Studio's active theme. In dark mode, error toasts (such as a failed save or an invalid SQL query) were a bright white card with a black "Console" button; every toast now uses Studio's popover, text and border colours, so it is a dark card in dark mode, whether dark mode follows the system or is chosen in Studio. Keyboard focus on a toast and on its action button now shows a ring in Studio's `--ring` colour, which stays visible on the dark card. In light mode toasts stay white, with these small differences: the text, the border and the "Console" button fill use Studio's greys (`#3a3b3c` text and button, `#e5e5e5` border, where they were `#171717`, `#171717` and `#ededed`), the button label uses the toast's font instead of the browser's default button font and loses 1px of vertical padding, and the focus rings are solid grey instead of translucent black. Toast size and position are unchanged.
- c6a6431: Filter and search uuid columns by any UUID Studio shows you. The nil UUID, the max UUID, UUIDv6 to v8 and IDs without RFC version bits are no longer rejected, and on Postgres an uppercase or space-padded UUID now finds its row instead of returning nothing (PRS-1280).

## 0.38.0

### Minor Changes

- a3b122a: Offer the `copy as` selection export in SQL view. Selected result rows and cell ranges copy or save as CSV or Markdown from the SQL toolbar, using the same menu, column order and header option as the table toolbar, so query output no longer has to leave Studio one cell at a time.

### Patch Changes

- 459624b: Make row selection clear, accessible and spreadsheet-like. Selected rows show a quiet tick in the first column instead of relying on a faint tint. A click selects a row and a click on a ticked row unticks it; Shift-click selects the range of rows in between; Cmd/Ctrl-click adds or removes a single row; dragging selects a range, and Cmd/Ctrl-drag adds another block. From a focused cell, Shift+Space selects its row, Shift+Up/Down extends the selection, and Cmd/Ctrl+Shift+Up/Down extends it to the first or last loaded row. The header box shows when some rows are selected and clears them in one click. Screen readers hear each row's selection state and a status such as "3 rows selected". Selecting rows no longer remounts every cell in the grid. Selected cell ranges now use the same plain tint as rows, without a box around every cell.
- f02fc1e: Make the bundled `.d.ts` files match the runtime bundles. `AbortError`, `AdapterError`, `createAdapterError`, `getAbortResult`, `STUDIO_LLM_ERROR_CODES` and `STUDIO_LLM_TASKS` are now real runtime exports of `@prisma/studio-core/data`, and the `data` and `ui` entrypoints use explicit `export type { ... }` lists, so importing a value that does not exist at runtime is now a TypeScript error instead of a `SyntaxError` at load time.
- 9d7c08b: Backspace and Delete on a focused cell now open its editor, so you can clear or retype a value without clicking. Text, number, JSON, date and time editors open empty; boolean and enum editors open their usual pick list. The change is staged when you save the edit as usual (Enter, Tab or clicking away), and Escape cancels it. Closing a cell editor with the keyboard no longer logs a React `flushSync` error in the console.
- c1ed187: Keep keyboard focus in the grid after Enter stages a cell edit, so you can keep typing into the next cell and Tab stays inside the grid.
- baba9ac: Fix running the SQL statement at the cursor on MySQL when the script contains backslash-escaped quotes (`'O\'Brien'`), backtick-quoted identifiers, or `#` comments. Studio now splits MySQL scripts with MySQL quoting and comment rules instead of sending several statements, or the wrong statement, to the database.
- b2afdc1: Add JSON copy/save export for Studio selections
- 99d7a8f: Make cell ranges follow the columns as they appear on screen when a column is pinned. Previously a pinned column kept its original position for selection, so Shift+arrow, dragging, Shift-click and Cmd/Ctrl+Shift+arrow could select the wrong columns, and copy and paste could use a different column order than the one shown.
- 3a92185: PostgreSQL `date`, `timestamp` and `timestamptz` values that a JavaScript `Date` cannot hold, such as `infinity`, `-infinity` and BC dates, now show as their Postgres text. Before, one such value made the whole table look empty, and the SQL view reported "Invalid Date". These values can be edited, and table filters accept `infinity` and `-infinity`. `createPostgresJSExecutor` now wraps the date parsers and serializers of the postgres.js client it receives, so create the executor before the client runs any query.
- bbe08ad: Make cell editing and cell selection work like a spreadsheet. The first click on a cell now only focuses it; click it again, double-click, press Enter or F2, or start typing to edit (typing is ignored when the focused cell is off screen or focus just arrived from elsewhere). Escape now cancels an edit instead of staging the typed value. Shift-click selects a block of cells from the focused cell, Cmd/Ctrl+A selects every cell on the page, and Cmd/Ctrl+Shift+arrow extends a range to the edge of the loaded data. A paste that would change more than 20 cells asks for confirmation first.
- 9ee7123: Keep an applied global search while edits are staged, so saving persists edits to rows that are only visible through the search.
- 6b32019: The SQL editor keeps a set height when a query runs, and you can drag its bottom edge to resize it; the height is remembered. Text selected on the current line is now highlighted. In the sidebar, Studio's views stay visible while the table list scrolls, and long table and stream names end in an ellipsis instead of making the sidebar scroll sideways.

## 0.37.0

### Minor Changes

- c988a36: Match Prisma Console's dark greys for surfaces, borders, text, and charts, and show the colour Prisma mark with white text in dark mode. Visualizer relation labels are readable in dark mode.
- c988a36: Add `themeMode` and `onThemeModeChange` props to `<Studio />` so embedding hosts can make Studio follow their own theme setting. `themeMode` accepts `"light"`, `"dark"`, or `"system"` and takes precedence over the preference stored in Studio; `"system"` follows the operating system live.

### Patch Changes

- 7ddc80c: The Migrations view, its navigation item and `readRecordedSchema` now read Prisma's tables from the `prisma` schema, the name Prisma ORM 8.0 gives them, and no longer from `_prisma`, which no ORM release created. They still fall back to `prisma_contract` for databases last changed by an ORM 8 release candidate, and read `prisma` when both hold a ledger. A `prisma` schema is treated as Prisma's only when it has a `ledger` table with Prisma's `migration_hash` and `destination_core_hash` columns, and `readRecordedSchema` no longer fails when the role may not use an application's own `prisma` schema.
- 5d47ece: Fix SQL editor lint markers that fell back to the start of the statement or landed on the wrong text. Comment markers inside quoted identifiers and Postgres dollar-quoted strings are no longer read as comments, and MySQL strings with backslash-escaped quotes or double quotes are read correctly. A name that only appears inside a quoted alias or a string is no longer marked in place of the table, and a missing table is marked even when its schema qualifier is quoted (for example `"main".orders`).
- 8db0a74: Draw model and enum cards straight and without tape on the migrations and schema comparison canvas, in both themes.

## 0.36.0

### Minor Changes

- d2e66d4: The Migrations view, its navigation item and `readRecordedSchema` now read Prisma's tables from the `_prisma` schema, the name Prisma ORM 8.0 gives them, and fall back to `prisma_contract` for databases last changed by an ORM 8 release candidate. When both schemas hold a ledger, Studio reads `_prisma`. `@prisma/studio-core/data/migrations` no longer exports the `LEDGER_QUERY`, `LEDGER_QUERY_WITHOUT_CONTRACT` and `LEDGER_PROBE_QUERY` constants; they had the old schema name built in and have no replacement in the public API.

### Patch Changes

- 7bf796f: Make the SQL editor easier to read: syntax highlighting now uses Prisma brand colours (cyan keywords, yellow strings, red literals, indigo types) and secondary text such as punctuation, comments and line numbers has stronger contrast in both light and dark mode.
- 7bf796f: Fix SQL editor lint markers: a statement that starts with a comment is no longer flagged as unsupported, Postgres errors now underline the right token instead of a spot 22 characters to the right, and missing names are matched as whole words outside comments and strings.

## 0.35.2

### Patch Changes

- 9f80cc0: Prisma Studio is now licensed under the plain, unmodified Apache License 2.0. The previous extra requirement to keep Prisma branding visible is gone: you can embed Studio and remove or replace its Prisma branding without a commercial license. This also applies to every previously published release of `@prisma/studio-core`, regardless of the license it originally stated. The Apache 2.0 license grants no rights to the Prisma name or logos beyond reasonable and customary use to describe the work's origin and reproduce the NOTICE content (section 6), so rebranded builds must not be presented as official Prisma products.

## 0.35.1

### Patch Changes

- ae23370: Declare `kysely` as a runtime dependency (`^0.28.20`) instead of bundling a private copy into `dist/`. This replaces the bundled kysely 0.28.10, which is affected by CVE-2026-32763, CVE-2026-33468 and CVE-2026-44635. Studio's `noParameters` mode on MySQL was exposed to CVE-2026-33468: a string value containing a backslash could break out of its inlined literal. Kysely now appears in your dependency tree, so `npm audit` and other dependency scanners can see it, your package manager can install future kysely patch releases without a new Studio release, and the `kysely` type imports in Studio's `.d.ts` files now resolve.

## 0.35.0

### Minor Changes

- d608b89: Refresh Studio's visual design with Prisma brand colours and Eclipse styling: DM Sans/DM Mono type, the official Prisma wordmark, an inset page card on a Console-matching canvas, quieter toolbars and controls, shared column badges, a Console-style canvas zoom bar, a subtle Prism-ray loading line, an in-cell "Copied" confirmation and a calmer date/time editor. Hosts should load DM Sans and DM Mono; Studio falls back to the system font otherwise.

### Patch Changes

- 3e8ef3b: Cap the SQL editor panel height so a long query scrolls inside the editor instead of pushing the `Run SQL` button off screen or collapsing the result grid to zero height.

## 0.34.1

### Patch Changes

- 1630dc9: Hide model status badges when viewing a recorded schema without a comparison.

## 0.34.0

### Minor Changes

- 041539d: Export the Migrations UI as a standalone recorded-schema component and a self-contained MCP Apps resource. Add a bounded reader for the latest Prisma 8 app contract so hosts can compare authorized branch databases with main.
- dc44731: Remember the schema visualizer's manual table layout. Dragged node positions are now stored in localStorage-backed UI state scoped per schema, so a manual arrangement survives leaving the visualizer and full page reloads. Tables without a remembered position (for example newly created ones) fall back to ELK auto-layout, and the `Reset layout` action clears the remembered layout.
- 1fbd26b: Show the total row count of the current result set in the data grid footer. The count uses the same filtered total that drives pagination, so it respects active filters and row search, formats with thousands separators, and hides when the adapter cannot count rows.

### Patch Changes

- 1b72949: Fix white page background around Studio in dark mode. When Studio runs in a full-page shell whose document has no host-authored background, the resolved theme now syncs to the document root (`color-scheme` plus Studio's background color), so overscroll areas and the space behind Studio's rounded corners match the active theme. Host pages that style their own `<html>`/`<body>` background are left untouched.
- 6415faf: Fix PostgreSQL enum array cell updates failing with "Update Operation failed" by always writing array values as explicit `array[...]` expressions with an array-type cast instead of relying on driver-specific array parameter serialization. Also preserve the original error name when errors are deserialized from the Studio BFF transport.
- 3e1c902: # Support libpq SSL parameters in Postgres connection strings

  Consume `sslrootcert`, `sslcert`, `sslkey`, `sslpassword`, and `sslmode` client-side when building the postgres.js client instead of forwarding them to the server, which rejected connections with `unrecognized configuration parameter "sslrootcert"`. The new `createPostgresJSConnectionConfig` helper in `@prisma/studio-core/data/postgresjs` translates a connection string into a stripped connection string plus TLS options (reading certificate files from disk) for `postgres()`.

- 3f4d84c: Fix grid column widths being reset when columns are pinned or unpinned. Resizing a column and then changing any column's pin state (which round-trips through the URL-backed `pinnedColumnIds` prop) wiped all user column widths and custom column ordering back to defaults. The reset now only happens when the set of columns itself changes.
- df3f210: Fix MySQL introspection failing on MariaDB. The adapter now detects MariaDB via `select version()` and uses a dedicated tables query that returns one row per column and groups the result on the client, avoiding `json_arrayagg` (missing before MariaDB 10.5), JSON casts (invalid syntax on MariaDB), and any server-side string aggregation that would be truncated at `group_concat_max_len`. Introspection also parses string-encoded `json_arrayagg` payloads returned by some MySQL transports.
- f6b4652: Fix `TypeError: crypto.randomUUID is not a function` when Studio is served over plain HTTP on a non-localhost host (non-secure context, e.g. `http://192.168.x.x:5555`). UUID generation now falls back to a UUIDv4 built from `crypto.getRandomValues` when `crypto.randomUUID` is unavailable.
- 9eeb555: # Show common PostgreSQL type aliases

  Display native PostgreSQL catalog type names by their common SQL aliases (`int8` -> `bigint`, `int4` -> `integer`, `int2` -> `smallint`, `float8` -> `double precision`, `float4` -> `real`, `bool` -> `boolean`, `bpchar` -> `char`) in the table header, filter column picker, and schema visualizer, including array types (`int8[]` -> `bigint[]`).

- 6c9e625: Fix broken horizontal scrolling in wide data tables. The column virtualization window now follows scrolling synchronously and only re-renders the grid when the set of mounted columns changes, so scrolling no longer jumps between columns and the last column is reachable. Focused-cell auto-scroll now runs at most once per focus change, so clicking a cell to edit no longer snaps the viewport back and off-screen focus targets no longer fight user scrolling. Also corrects the virtualization window offset when columns are pinned.
- cb4f6d5: # Fix SQLite date-like column edits producing NaN

  SQLite columns declared as `date`, `datetime`, or `timestamp` get NUMERIC affinity, so Studio treated their date-string values as numbers and coerced edits to `NaN`. Date-like declared types are now edited as text and stored as-is, and numeric cell edits, pastes, and filters only coerce input to a number when it actually parses as one — non-numeric text is kept as text, matching SQLite's NUMERIC-affinity semantics, so `NaN` is never written.

- 780cfcc: Fix the "Refresh table" button giving no immediate feedback. The button now spins and disables for the whole refresh (schema re-introspection plus the row refetch), and a failed refresh keeps the last successfully loaded rows visible with an inline error notice (message, source, failed SQL preview, and retry) instead of only a generic message-less toast. Operation-error toasts now also include the underlying error message as their description.
- 3fec72a: Fix saving staged cell edits silently failing for rows loaded beyond the first batch when infinite scroll is enabled. Row update, delete, and insert mutations now target the same rows-collection scope the grid displays instead of the paginated first page.
- 099b7da: Allow UUID v6–v8 values in column filters.

## 0.33.0

### Minor Changes

- c341072: # Fix duplicate startup introspection requests

  Avoid cancelling and repeating introspection requests when Studio initially mounts.

## 0.32.0

### Minor Changes

- ed30e6e: Add a Prisma Next Migrations view. When the connected database carries a Prisma Next migration ledger (`prisma_contract.ledger`) with at least one applied migration, Studio shows a Migrations navigation item with a newest-first timeline of every applied migration — name, apply time, operation count, destructive-change markers, and compact `+`/`−`/`~` chips summarizing what each migration changed.

  Selecting a migration renders a visual, FigJam-style diff canvas built from the contract snapshots Prisma Next records alongside the ledger: added, removed, and changed models as color-coded cards with per-field before → after details (type, nullability, defaults, primary keys), enum cards, and relation edges. An All models toggle expands to the migration's full schema, switching migrations morphs the canvas over ~500ms instead of rebuilding it, and the selected migration is URL-addressable.

  Collapsible detail panels behind a drag-resizable split show the executed SQL per operation and a Prisma-schema-style line diff of the before/after schema, with long unchanged runs collapsed into click-to-expand folds.

  Databases whose ledger predates contract snapshots keep the timeline and SQL panel and show an update notice in place of the canvas. Requires a database migrated with a Prisma Next version that records contract snapshots for the visual and schema diffs.

## 0.31.2

### Patch Changes

- ff11835: Fix PostgreSQL text array cell edits when queries are compiled with inline values.

## 0.31.1

### Patch Changes

- e1583e5: Improve observability stream previews with concise evlog request summaries and otel span summaries.

## 0.31.0

### Minor Changes

- a241cd8: Add stream request observability

## 0.30.0

### Minor Changes

- 9d45420: Add Query Details copy actions

## 0.29.0

### Minor Changes

- f05f7b9: Fix schema-aware SQL execution, linting, and Studio navigation so SQL queries and diagnostics resolve unqualified identifiers against the selected schema instead of always relying on the adapter default schema.

## 0.28.0

### Minor Changes

- 0e1cd4e: Expand Prisma Streams support across Studio with a dedicated stream browser, live stream aggregations, stream diagnostics, routing-key browsing, WAL history handoff from tables, and a more flexible demo/runtime setup for local and external Streams servers.
- 15e6e11: Add an optional Studio Queries view backed by query-insights snapshots from the Studio BFF bridge.
  Render SQL result visualizations with Studio-owned Bklit chart configs instead of Chart.js configs.

## Upcoming

### Patch Changes

- Keep the latest sort or filter change authoritative by aborting superseded table reads and ignoring older async URL writes, so slow earlier queries can no longer overwrite the visible rows.
- Keep wide text and JSON columns capped to the grid's existing max width, so oversized cell values clip with an ellipsis instead of blowing the table open.
- Fix staged PostgreSQL enum-array edits, so saving a changed `enum[]` cell writes successfully instead of failing on an invalid quoted cast type.
- Keep PostgreSQL `date` and `timestamp` cells aligned with the stored values by normalizing `postgres.js` results before Studio renders them, so host-local timezones no longer shift table timestamps.
- Let `Cmd/Ctrl+C` fall back to the focused grid cell when nothing is selected, so spreadsheet-style keyboard navigation still supports immediate copy.
- Simplify the Compute demo bundling path around `@prisma/dev@0.22.3`, so the deploy build no longer manually copies PGlite runtime assets and plain Bun server bundles no longer need `--packages external`.
- Auto-arrange the schema visualizer with ELK, space disconnected tables cleanly, and add a `Reset layout` action while keeping dragged node positions when you leave and return.
- Add optional Prisma Streams setup support, wire the `ppg-dev` demo to Prisma Dev's Streams server, and show live stream names in a new sidebar `Streams` section.
- Add a dedicated stream event view with infinite scrolling, expandable rows, and summary columns for time, key, indexed fields, preview text, and payload size.
- Keep stream event counts live while a stream is open, and reveal newly arrived events in 50-row batches without snapping the current list.
- Work around the current `@prisma/dev` Compute asset-resolution gap by copying stable PGlite runtime filenames into the deploy bundle and bundling the Prisma Streams local worker, so the packaged demo can boot correctly on Compute with WAL syncing still enabled.
- Add automatic Compute preview deploys for pull requests, so branch builds land in the `studio-preview` project, comment their live URL on the PR, and clean themselves up when the branch is deleted.

## 0.27.3

### Patch Changes

- Keep AI-generated SQL staged in the editor instead of auto-running it, and focus the SQL editor so `Cmd/Ctrl+Enter` or `Run SQL` stays the explicit execution step.

## 0.27.2

### Patch Changes

- Remove the temporary `aiFilter` and `aiGenerateSql` compatibility path, so `llm({ task, prompt })` is the only supported Studio AI integration hook.

## 0.27.1

### Patch Changes

- Collapse Studio AI integration to one optional `llm({ task, prompt })` hook, so table filtering, SQL generation, and SQL result visualization all reuse the same embedder transport and typed error contract.

## 0.27.0

### Patch Changes

- Add AI SQL result visualization with a right-aligned `Visualize data with AI` summary action, automatic chart generation for AI-written queries when the model says the result is worth graphing, original AI-request context passed into chart generation, a centered/clamped in-grid chart band, and clearer retry handling when the provider hits its output token limit.
- Keep `Generate SQL with AI` request history in local TanStack storage, and let an empty focused AI prompt browse older requests with `ArrowUp` / `ArrowDown` as placeholder previews before committing one back into the input.

## 0.26.0

### Patch Changes

- Add optional AI SQL generation in the SQL view, now with concrete database-engine prompt context, immediate execution of the generated query, and up-to-two AI correction retries when the database returns an execution error.

## 0.25.2

### Patch Changes

- Keep the local Anthropic AI-filter demo out of server logs by avoiding API-key and prompt logging.
- Honor Prisma's `CHECKPOINT_DISABLE=1` telemetry opt-out so embedded Studio can suppress checkpoint usage-data requests.
- Add live theme controls to the `Cmd/Ctrl+K` palette, including a `Match system theme` toggle that follows the real system color scheme, inline `Light`/`Dark` overrides, keyboard-selectable appearance rows, pre-paint theme syncing plus view-transition smoothing to avoid flicker, and dark-mode fixes that recolor Studio surfaces while keeping confirmation dialogs, toolbar buttons, filter pills, staged-edit cells, visualizer nodes, grid content, pagination text, and the Prisma navigation logo readable.
- Keep command-palette theme toggles working in Chrome, so `Match system theme` can be turned off again by mouse or keyboard without dismissing the palette.

## 0.25.1

### Patch Changes

- Polish the `Cmd/Ctrl+K` command palette spacing and standardize its ShadCN command shell, and switch the table `copy as` export menu to standard ShadCN menu primitives with a proper checkbox toggle.

## 0.25.0

### Patch Changes

- Add inferred reverse relation columns for inbound foreign keys, so parent tables can jump straight into filtered related rows without manually rebuilding the reverse lookup.
- Tighten the table footer into a single pagination control group with an editable page field, a preset rows-per-page dropdown, and a shared infinite-scroll mode that always loads in fixed 25-row chunks, fills the viewport, and appends new rows without jumping back to the top.
- Keep the sticky top-left selector header above the scrolling selector column, so the empty corner cell stays visible while the grid moves.

## 0.24.0

### Patch Changes

- Wrap long SQL editor lines inside the SQL view instead of letting the query input stretch past the viewport width.

## 0.23.0

### Patch Changes

- Stage edits across multiple cells and rows, add spreadsheet-style focused-cell navigation with arrow keys, `Enter`, and `Shift`-selection, keep staged and inserted cells anchored with visible focus/highlight treatment, and confirm or lock batch write flows until the user saves or discards.

## 0.22.3

### Patch Changes

- Add a `copy as` toolbar menu for selected rows and cells, with Markdown/CSV copy and save actions plus optional column headers.

## 0.22.2

### Patch Changes

- Keep Studio usable when startup introspection fails by showing retryable diagnostics, preserving the last successful schema snapshot on refresh errors, and falling back to `UTC` when non-critical timezone metadata cannot be read.
- Add a counted delete confirmation dialog for selected table rows, so destructive row deletes are explicit before they run.

## 0.22.1

### Patch Changes

- Keep the `Cmd/Ctrl+K` palette scrolled to the active keyboard selection, so moving into lower results no longer highlights hidden commands.

## 0.22.0

### Patch Changes

- Add a compact `Cmd/Ctrl+K` command palette with context-aware table actions, top-3 table navigation, a `x more...` handoff into the existing sidebar table search, centered popup styling for embedded Studio, immediate arrow-key navigation on open, and two-mode `Search rows` / `Filter with AI` commands that either focus the toolbar inputs or execute typed payloads directly.
- Keep the original AI filter request attached to generated filter pills, showing it on hover in a green info bubble while preserving the existing yellow warning bubble for invalid filters.
- Animate pinned and drag-reordered columns into their new positions so table layout changes clearly slide instead of abruptly jumping.
- Improve grid column resizing by centering the resize handle on the real header boundary, widening the hit target, capping default widths at 400px, and clipping overflowing header/cell content when columns are narrowed.
- Keep pagination controls visible while loading another page of the same result set instead of letting the footer disappear during the fetch.
- Let the existing sidebar table-name filter support `ArrowUp` / `ArrowDown` and `Enter`, close itself on selection, and hand focus to the next table grid so filtered table browsing stays fully keyboard-driven.

## 0.21.1

### Patch Changes

- Remove the built-in Studio fullscreen header button, and keep fullscreen as a demo-owned browser control instead of package-level chrome.
- Validate saved SQL filter pills in the background with the shared SQL-lint transport, turning broken `WHERE` clauses into yellow warning pills with the lint error while leaving the already-applied URL filter untouched.

## 0.21.0

### Patch Changes

- Add optional AI-assisted table filtering so embedders can translate natural-language requests into the same inline, URL-shareable filters used by manual filtering, with type-aware operator rules, one-shot correction retries, and yellow warning pills for filters that are still syntactically invalid.
- Hide the AI filter affordance unless Studio is actually configured with an `aiFilter` hook, and let the local demo disable Anthropic-backed AI filtering explicitly through `STUDIO_DEMO_AI_FILTERING_ENABLED`.
- Add advanced inline SQL filter pills that accept raw `WHERE` clause fragments, keep them URL-shareable like normal filters, and let AI filtering fall back to SQL only when predefined operators cannot express the request.
- Keep inline filter pills synced with the URL when switching between tables, so returning to a table does not resurrect stale filters that are no longer applied.

## 0.20.1

### Patch Changes

- Keep the SQL editor responsive after large result sets by isolating the result grid from editor typing, so follow-up query edits do not freeze the view.
- Keep inline filter pills visually stable inside embedded hosts by explicitly resetting pill control sizing, font metrics, and button/input appearance.

## 0.20.0

### Patch Changes

- Filter tables faster with a simple column picker and fixed inline filter pills that stay visible above the grid, discard unused drafts cleanly, and keep URL-shareable filters intact.

## 0.19.3

### Patch Changes

- Keep SQL drafts stable across navigation by restoring from persisted local storage state and avoiding default-query overwrites, and simplify SQL execution controls with a single Run/Cancel toggle button.

## 0.19.2

### Patch Changes

- Fix PostgreSQL SQL-lint fallback compatibility by using plain `EXPLAIN` output, avoiding object-shaped payloads that some BFF executors reject.

## 0.19.1

### Patch Changes

- Bring SQL editor linting to MySQL and SQLite with inline diagnostics, while keeping dialect-aware highlighting and schema autocomplete across all supported SQL engines.

## 0.19.0

### Patch Changes

- Upgrade SQL authoring with a CodeMirror-based editor that adds dialect-aware highlighting and live schema autocomplete.
- Add inline PostgreSQL SQL lint diagnostics over the existing authenticated BFF channel, with strict guardrails for single-statement parse/plan validation.
- Run SQL quickly with `Cmd/Ctrl+Enter`, including statement-at-cursor execution for multi-statement scripts.

## 0.18.0

### Patch Changes

- Improve wide-table responsiveness with center-column virtualization and lower main-thread render work during pagination and interaction.
- Default table sorting to primary key ascending when the active table has a primary key.
- Persist pinned columns in URL state via `pin=...`, including pinned-column order.
- Replace header dropdown actions with inline pin/sort controls that stay visible when active and appear on hover when inactive.
- Fix pinned-column rendering edge cases with virtualization and sticky layering.
- Stabilize pinned-column drag reorder so URL/state updates are reliable and cross-zone drags do not shift non-dragged headers.
- Improve column resize usability by realigning and widening the resize hit target at the header boundary.

## 0.17.0

### Patch Changes

- Navigate large schemas faster with inline sidebar table-name search that updates instantly and supports literal special characters like `_`.
- Search rows in the active table with a dedicated global search that combines text matching with typed matching for booleans, numbers, UUIDs, dates, and times.
- Spot matches quickly in results with yellow in-cell highlights for matching text.
- Keep full-table search safe on large datasets with debounced input, one active search at a time, and a clear 5-second timeout message when scans are too expensive.
- Expand PostgreSQL row search coverage to built-in type families beyond plain text, including JSONB and array-backed data via text-rendered fallback matching.
- Hide row-search controls automatically when connected to a database adapter that does not support full-table row search.

## 0.16.3

### Patch Changes

- add a supported `bun build` flow for the `demo:ppg` server via `pnpm demo:ppg:build`/`pnpm demo:ppg:bundle`, externalizing package imports so Prisma Dev can load PGlite runtime assets from `node_modules` in bundled runs
- make demo server project-root resolution resilient for bundled output paths so source watching and CSS entry loading still resolve correctly
- align `engines.node` with Prisma runtime support (`^20.19 || ^22.12 || ^24.0`) so Node 20.19.x CLI consumers can install `@prisma/studio-core`
- add a dedicated SQL view with raw query execution, cancel support, result rendering, and session query history replay

## 0.16.2

### Minor Changes

- migrate Studio’s active-table data flow and shared table UI state to TanStack DB collections, replacing ad-hoc React Query cache patching and local hook state for filtering, sorting, selection, staged rows, and shared Studio UI preferences

### Patch Changes

- enforce numeric SQL ordering semantics for numeric columns in PostgreSQL select queries
- reset pagination to the first page when table sorting changes
- serialize sort/page URL writes so sort changes are not dropped on non-zero pages
- preserve adapter row order in grid rendering so URL-driven sorting is reflected in visible row order
- prevent UI-state cleanup crashes when ephemeral keys have already been removed
- clarify timestamp/time editing context by labeling picker inputs with the local UTC offset
- clear stale multi-cell selection highlights when clicking outside the selected range
- prevent column-header text stretch/shrink artifacts during drag reordering
- fix bottom pagination bar clipping so the page input remains fully visible

## 0.16.1

### Patch Changes

- fix table-switch selection regressions so column mapping rehydrates per schema and FK/reference columns (and columns to their right) remain selectable and included in copied row output
- harden context-menu copy semantics by honoring explicit empty-string `copyText`, preventing duplicate clipboard writes from chained events, and centralizing grid interaction suppression checks used by grid selection and cell editing

## 0.16.0

### Patch Changes

- elevate Studio grid editing with spreadsheet-like interactions: rectangular multi-cell selection, drag-to-expand ranges, bulk copy/paste across cells and rows, and row selection mode from the spacer column (drag, shift-toggle, right-click, and top-left select-all toggle)
- improve reliability and polish of selection/edit workflows by restoring clean text-vs-cell selection transitions, preserving click-to-edit behavior, preventing context-menu copy click-through side effects, and keeping pinned spacer cells visually correct while horizontally scrolling

## 0.15.0

### Minor Changes

- Moved to a different repo. No longer differentiates between OSS and licensed. No longer supports Accelerate.

## 0.13.1

### Patch Changes

- fix introspection errors in vitess

## 0.13.0

### Minor Changes

- enable mysql in accelerate.

## 0.12.0

### Minor Changes

- show parameters in console
- sql.js executor

### Patch Changes

- apply transformations in sqlite writes.
- sqlite nullable was flipped. also no handling of INTEGER PRIMARY KEY being non-nullable implicitly.

## 0.11.2

### Patch Changes

- sqlite auto-increment introspection

## 0.11.1

### Patch Changes

- sqlite default value introspection
- mysql default value introspection.

## 0.11.0

### Minor Changes

- lots of improvements to inputs, cells, defaults, etc.
- (postgres) column default value introspection

### Patch Changes

- implement postgres autoincrement introspection

## 0.10.0

### Minor Changes

- proper handling of composite primary keyss

## 0.9.0

### Minor Changes

- core is now properly documented with updated licensing and README.

## 0.8.2

### Patch Changes

- sort tables alphabetically in nav

## 0.8.1

### Patch Changes

- fix select query conflicts

## 0.8.0

### Minor Changes

- mysql support

## 0.7.0

### Minor Changes

- sqlite support

## 0.6.0

### Minor Changes

- removed ctid as it was breaking reading from views

## 0.5.3

### Patch Changes

- remove @prisma/client from peer deps.

## 0.5.2

### Patch Changes

- fix SSR full page refresh failures.

## 0.5.1

### Patch Changes

- tracking.. shh!
- Fix padding on icon buttons

## 0.5.0

### Minor Changes

- add postgresjs executor

### Patch Changes

- fix issues with enums and uuids

## 0.4.0

### Minor Changes

- Adds createPrismaPostgresHttpClient wrapper

## 0.3.4

### Patch Changes

- Fix svg bundling

## 0.3.3

### Patch Changes

- Fix bumping

## 0.3.2

### Patch Changes

- Include license file

## 0.3.1

### Patch Changes

- Fix empty publish

## 0.3.0

### Minor Changes

- remove inferRowFilter from public API.

### Patch Changes

- fix inserts failing for special data types.
- Reload schema on refresh
- fix no floaters when in fullscreen mode

## 0.2.6

### Patch Changes

- Remove inclusion in JS

## 0.2.5

### Patch Changes

- Fix CSS

## 0.2.4

### Patch Changes

- Fix uuid filters
- Upgrade to Tailwind 4
- Fix CSS

## 0.2.3

### Patch Changes

- Cell validations have been added
- Added darkmode support, major improvements to overall theming

## 0.2.2

### Patch Changes

- filtering by enum was not working

## 0.2.1

### Patch Changes

- build issue with esbuild+reactflow and require('react')

## 0.2.0

### Minor Changes

- Bump for console

## 0.1.0

### Minor Changes

- accelerate http client is now an executor. added abort signal supports to adapters and executors.
- pglite adapter and executor
