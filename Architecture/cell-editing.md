# Cell Editing Architecture

This document is normative for editable-cell behavior in Studio table views.

Cell editing MUST flow through `WriteableCell` + input components + mutation hooks. Do not introduce ad-hoc inline editors or direct adapter writes.

## Scope

This architecture governs:

- how edit popovers open/close
- how input components are selected and state-managed
- how staged edits move between cells
- how Save/Cancel actions behave
- how staged cell edits are persisted

## Canonical Components

- [`ui/studio/cell/WriteableCell.tsx`](../ui/studio/cell/WriteableCell.tsx)
- [`ui/components/ui/popover-cell.tsx`](../ui/components/ui/popover-cell.tsx)
- [`ui/studio/input/get-input.tsx`](../ui/studio/input/get-input.tsx)
- [`ui/studio/input/use-input.ts`](../ui/studio/input/use-input.ts)
- [`ui/studio/input/InputActions.tsx`](../ui/studio/input/InputActions.tsx)
- [`ui/studio/views/table/ActiveTableView.tsx`](../ui/studio/views/table/ActiveTableView.tsx)

## Open/Close Contract

Editable cells MUST use `PopoverCell` composition:

- `PopoverCell`
- `PopoverCellTrigger`
- `PopoverCellContent`

Open behavior rules:

- Like a spreadsheet, the first primary click on a cell only focuses it (the grid sets focus on mousedown). A primary click on a cell that already had focus when the press started, a double-click, `Enter`, `F2`, or typing a character opens the editor. `WriteableCell` records whether the cell was focused at mousedown, because by `click` time every clicked cell looks focused.
- Shift, Cmd/Ctrl and Alt clicks MUST NOT open the editor; they belong to selection.
- Open MUST be suppressed when grid interaction suppression is active.
- Non-primary pointer buttons MUST NOT open editor.

Close behavior rules:

- Save action closes popover.
- Cancel action closes popover.
- Clicking or focusing outside the editor MUST close the popover and stage the current value when the input has a real change.
- Escape handling is controlled by `usePopoverActions`. Cancelling MUST NOT stage: closing blurs the input, which the popover reads as focus moving outside, so `usePopoverActions` ignores that interact-outside commit once cancel has started.
- Saving or cancelling from the keyboard MUST leave keyboard focus in the grid. Staging a changed value closes the table view's editor synchronously and focuses the grid scroll container, so `usePopoverActions` only blurs the editor element that had focus before the save, and only if it still has focus. Blurring whatever is active afterwards would drop focus onto `<body>`, where typing-to-edit is ignored and Tab leaves the grid.

Do not bypass these rules by manually toggling arbitrary local booleans.

## Input State Contract

All editor input components MUST use `useInput` (or equivalent TanStack DB-backed state) for in-progress values.

- `useInput` stores value in `useUiState`.
- ephemeral input keys MUST use `cleanupOnUnmount: true`.
- editor state keys SHOULD be stable per mounted editor instance using `useStableUiStateKey`.

Do not move editor draft values into unrelated global stores.

## Input Type Dispatch Contract

`get-input.tsx` is the single dispatcher for editor component selection.

Selection rules MUST remain centralized here:

- arrays/json -> `JsonInput`
- datetime -> `DateInput` (typed values are read without guessing and blocked when impossible or ambiguous; see [postgres-temporal-values.md](postgres-temporal-values.md))
- time -> `TimeInput`
- boolean -> `BooleanInput`
- enum -> `EnumInput`
- numeric -> `NumericInput`
- binary (`editsAsBytes`) -> `RawInput` with `bytes`
- fallback -> `RawInput`

Do not duplicate datatype branching in callers.

Binary cells (PRS-1463) MUST edit as the same `\x…` hex the grid shows, never as the Buffer JSON the value arrives in:

- `editsAsBytes` (`ui/studio/input/bytes-draft.ts`) selects hex editing when the column is a bytes type (`isBytesDataType`) and the value is bytes. An empty cell edits as hex only when its column always holds bytes: a SQLite column declared without a type (BLOB affinity, any value) and a `bit` column (a bit string in PostgreSQL) keep the text editor, as does a non-bytes value such as text stored in a SQLite BLOB-affinity column.
- The editor shows every byte (the grid's 64-byte preview is display only). A changed draft is staged only when it is `\x` followed by hex digit pairs (`parseBytesDraft`, surrounding whitespace ignored, `\x` alone is no bytes); anything else, including text and the old Buffer JSON, MUST block the save with a validation message, so text is never written as bytes. A cleared draft stages NULL (or leaves an insert cell untouched); in a NOT NULL column it is blocked, since `\x` is the empty value. The insert row's "Set to empty string" action is not offered for binary cells.
- Valid hex is staged as Buffer JSON (`{ type: "Buffer", data }`), the shape the grid already receives and formats as hex. The data layer writes a bytes value in a bytes column through each dialect's own hex decoder: `applyTransformations` takes a required `bytesExpression` (`decode($1, 'hex')` in PostgreSQL, `unhex(?)` in MySQL, an `X'…'` literal in SQLite, whose `unhex()` only exists since 3.41 and whose digits are checked by `assertHexDigits` before they enter the statement). Query parameters cross the BFF as JSON, so written bytes MUST NOT travel as an object parameter. MySQL reads an inserted row back by its primary key, so that read-back matches a binary key through the same decoder (`applyInferredRowFilters` takes an optional `bytesExpression`), padded with zero bytes to the width of a `binary(n)` column (`DataType.byteLength`), since MySQL stores and compares those padding bytes, and as a number for a `bit` column, which MySQL compares with a string as a number. (Update and delete filters on a binary primary key still pass the key as Buffer JSON, which MySQL can't match: PRS-2092.) `data/bytes.ts` holds the byte reading shared by the grid display and the write path.

`RawInput` picks its field once, when the editor opens, so the field never swaps (and drops focus) mid-edit:

- `string`-group columns (and any other value that already contains a line break, such as a PostgreSQL `xml` value or an untyped SQLite column) MUST edit in the ShadCN `Textarea`. A single-line `<input>` silently strips line breaks from its value, so it MUST NOT be used for a value that has one (PRS-1239).
- Other raw types (`uuid`, `inet`, ...) keep the single-line `Input`, where a line break is never valid.
- The textarea MUST NOT be a React-controlled field, and React MUST NOT see its `input` events. React writes a textarea's whole text (its `defaultValue`, the element's text node) when it mounts it, whenever it updates it, and after every `input` event that reaches its root listener, controlled or not, and each write restyles the field: about 16 ms per keystroke on a 300 KB value in Chrome. So `RawInput` renders a memoized, uncontrolled `Textarea` once, puts the draft in it through `.value` (in a layout effect, only when the two differ, so a draft reset still reaches it), and reads typing from its own native `input` listener, which stops the event at the field. `normalizeLineBreaks` runs once per stored value and `restoreLineBreaks` only on save, never per keystroke.
- The textarea grows with its content (height set from `scrollHeight` in a layout effect, which works in every browser, unlike CSS `field-sizing`) up to 16rem, capped by the popover's `--radix-popover-content-available-height` so a tall editor never runs off a short window, then scrolls. While the text is taller than the box, `scrollHeight` already is its height, so the box is reset to `auto` and measured again only when the text may have got shorter than the box, and its height is written only when it changes; typing within a line of a long value that scrolls therefore writes no style. A value with line breaks opens with the caret at the end, so a stray keystroke can't replace it; other values open fully selected, like the single-line input (Radix selects an input's text itself but not a textarea's, so `RawInput` calls `select()`).
- A browser reports a textarea's line breaks as `\n` (it reads `\r\n` and `\r` as `\n`). The draft is kept in that form and compared with the stored value written the same way, so an unchanged value is never staged. A changed draft is staged through `restoreLineBreaks` (`ui/studio/input/line-breaks.ts`), which decides which of the draft's line breaks were already stored and writes those back exactly as stored. Unchanged lines are matched first (the common first and last lines, then lines that appear exactly once on each side and keep their order, so a repeated line never pairs with the wrong copy), and a line break between two matched lines that were neighbours keeps its stored form. Each run of changed lines between them is matched on its own: with as many line breaks as before, they keep their stored forms in order; otherwise a Myers character diff of the run decides. When the draft has as many lines as the stored value and every unique matched line kept its place, the edits stayed within lines, so every line break keeps its stored form in order. When one moved (a line removed in one place and another added elsewhere), a character diff of everything between the common first and last lines decides instead; matching those unique lines directly could pair a line that equals another only by chance (`xy` edited to `y` next to a stored `y`). A line break the user typed uses the stored value's style when it used only one, and `\n` otherwise. The result MUST always have the draft's lines (`normalizeLineBreaks(result) === draft`), so a kept lone `\r` that would land straight before an `\n` (and read as one `\r\n`) is written as `\r\n`. The character diff is capped so a save never stalls the page: one `MAX_DIFF_STEPS` budget per save, shared by every run it diffs, and `MAX_EDIT_SIZE` edits per diff. A diff that would go past either limit, even partway through a step, matches nothing, and its run's line breaks are written as new. The final text can't always say which line break is which (Enter next to an existing break, a line added in one place and another removed elsewhere with only repeated lines between them), and then a neighbouring stored form may be used.

Every dispatched input MUST be wrapped by `ColumnTypeLabel` so the DB column type Studio believes the column has is surfaced inside the editor popover (see `Architecture/introspection.md` → "Cell Editor Type Label"). This makes schema drift visible instead of producing a silently wrong widget. When an embedder sets `chrome.columnTypes: false`, `ColumnTypeLabel` omits the type/nullable header strip while keeping the wrapped editor intact; when `chrome.refreshSchema: false`, the tooltip omits the instruction to use `"Refresh schema"`.

## Readonly And Writeability Rules

A cell is editable only when both are true:

- table-level writeability allows it (`canWriteToCell`)
- column is not autoincrement and not computed

Readonly behavior MUST be enforced in editor input props and save actions.

## Save/Cancel Contract

All inputs MUST expose save/cancel through `InputActions` + `usePopoverActions`.

Required semantics:

- Enter/Return (without shift) stages the current value. Shift+Enter is left to the field, so a textarea (text, JSON) inserts a line break.
- While an input method is composing, `usePopoverActions` MUST ignore the key: Enter confirms the composition and Escape abandons it, and neither may save, cancel or navigate the edit. A key is the input method's when `isComposing` is set, or when it reports `keyCode` 229 while a composition is active (tracked from `compositionstart`/`compositionend` on the document), or, in Apple's WebKit (`navigator.vendor` starting with `Apple`: Safari and every iOS browser), as the first key after one ended: Safari ends the composition first, then sends the confirming Enter with `keyCode` 229 and `isComposing` false. `keyCode` 229 MUST NOT otherwise block a key: some Android soft keyboards report it for every key, Enter included, right after the word being typed ends its composition, and that Enter must still save.
- Tab stages the current value and opens the next editable cell to the right. At the end of a row, it MUST wrap to the left-most editable cell on the next row when one exists.
- Shift+Tab MUST stage the current value exactly like Tab (a blocked save keeps the editor open) and open the previous editable cell. At the first editable cell of a row, it MUST wrap to the last editable cell on the previous row when one exists (the insert rows sit above the table rows); at the very first cell it stages and closes the editor, leaving focus on that cell, as Tab does at the very last cell. `usePopoverActions` reports it as the `"shift-tab"` navigation direction. Tab and Shift+Tab walk the editable columns in editing order (primary key first, then by name), which matches the on-screen order until columns are pinned or reordered.
- Tab, Shift+Tab and `Cmd`+arrow navigation MUST move the grid's focused cell along with the editor. The grid only scrolls its focused cell into view, so an editor opened on a column scrolled out of the rendered range (a wrap to the far end of a wide row) would otherwise never appear, and the grid would ignore the keyboard while it is open.
- `Cmd/Ctrl` + arrow keys stage the current value and move editing into the adjacent editable cell in that direction when one exists.
- Pointer/focus dismissal outside the editor MUST stage the current value before the popover closes when the input changed.
- Escape triggers cancel.
- Editor footer actions marked with `EDITOR_ACTION_ATTRIBUTE` (the insert row's `Set to NULL` and `Set to empty string`) MUST be reachable without a mouse. The down arrow (no modifiers) moves focus from an empty input, textarea or checkbox to the first action and on to the next; the up arrow moves back, ending on the input. A focused action handles `Enter` and `Space` itself, like a native button, and `Escape` still cancels. Tab keeps its cell-navigation behavior, so filling a row with Tab is unchanged.
- `EnumInput` MUST be usable without a mouse. Its values are a ShadCN `ToggleGroup` (`type="single"`, so each value is a `radio`) that behaves like a radio group: when the editor opens, focus lands on the current value (or the first value when none is picked), and the arrow keys, `Home`/`End` and `PageUp`/`PageDown` move focus between the values, wrapping at either end, and pick the value they land on. `Enter`, `Tab`, `Cmd`+arrow and a click outside therefore stage what the keyboard moved to, and `Escape` cancels it. Each value moves focus in its own `keydown` handler and prevents the default, which stops the toggle group's own move: that one runs on a later task, and Chrome handles queued key presses before it, so a quick `Enter` after an arrow would stage the value the keyboard was leaving. A click on the row's empty padding focuses the row itself, which the toggle group leaves there, so the row also handles those keys while it has focus itself, moving from the picked value. Clicking a value picks it without staging; clicking the picked value again keeps it picked.
- The inline editor popover MUST keep the cancel action but MUST NOT expose a per-cell save button once table-level staging is enabled.
- Staging should only submit when value changed according to component rules.
- Empty value semantics (`NULL`, default, empty string) MUST be explicit and type-aware per input component.
- An input can reject a save (e.g. failed validation) by signalling `"block"` from its `onSave`: the editor stays open with focus intact, nothing is staged, and Tab/`Cmd`+arrow navigation does not move off the cell. Outside dismissal still closes the editor without staging, unless the input passes `keepOpenOnBlockedOutsideInteraction`, as `JsonInput` does.
- `JsonInput` MUST NOT throw on text that isn't valid JSON. It MUST block the save, show "Not valid JSON" with the parser's reason, and keep the typed text on Enter, Tab and a click outside, because a long JSON draft is costly to retype (PRS-1223). `Escape` still cancels.
- `NumericInput` (and numeric value coercion in paste/filter paths) MUST never stage `NaN`: a changed draft is only staged when it is a finite number, and any other non-empty text (including whitespace-only) MUST be rejected with a short validation message instead of being passed through as text or cleared to an empty value (PRS-1221: staging NaN reached PostgreSQL as NULL; raw text made SQLite affinity rules silently store TEXT). SQLite columns with date-like declared types (`date`, `datetime`, `timestamp`) are introspected with group `string` so they edit as text in the first place. A validated draft is staged as the text itself, NOT converted through `Number`: a 64-bit float cannot represent most decimals beyond ~15-17 significant digits or integers above 2^53, so converting would silently round what the user typed (PRS-1210, PRS-1211); the database applies the column's own scale. Validation MUST accept only finite decimal literals (`Number` also accepts hex/octal/binary forms like `0x1F`, which a numeric column must not receive as text). A draft that denotes an integer MUST be rewritten to plain digits by moving the decimal point exactly (`1e3` → `1000`, `1000.0` → `1000`), because PostgreSQL's integer columns reject exponent and decimal-point forms while numeric columns store the same value either way; the rewrite MUST NOT round through `Number`, and a zero draft (`0`, `-0`, `0e999…9`) MUST resolve to plain `0` before its exponent is expanded, because a huge exponent would overflow `Number` and make `"0".repeat` throw. A zero draft for a MySQL `year` column (numeric group with `format` `YYYY`) MUST be submitted as the number `0`, because MySQL reads the string `'0'` as the two-digit year 2000 while numeric `0` stores 0000; the YEAR range (0-2155) is exactly representable as a 64-bit float. The node-sqlite executor MUST read integers as bigints and convert in-safe-range values back to numbers, returning out-of-range integers as exact strings: node:sqlite throws `ERR_OUT_OF_RANGE` when a returned INTEGER exceeds the safe range, so a row that holds such a value (now storable exactly, PRS-1210) would be unreadable even though the write had already committed. The staged-update layer MUST compare a staged numeric string with a persisted number of the same value as equal within numeric columns only, so retyping the displayed value clears the staged change instead of leaving a no-op rewrite behind; cells of other groups may legitimately change type through their editor (editing a JSON cell holding the number `1` to the JSON text `"1"` is a real edit that MUST stay staged), so the equivalence MUST be gated on the column's `datatype.group`. The comparison MUST be exact at the string level (leading/trailing zeros stripped, decimal point folded into an exponent that is compared but never expanded), never through `Number`, because rounding the draft first would clear real edits such as `1.0000000000000001` staged over a persisted `1`.

## Focused-Cell Contract

Table views MUST keep a shared focused-cell coordinate outside edit mode:

- Focus state lives separately from selection and staging state under `datagrid:${gridScope}:focused-cell`.
- Initial focus MUST land on the top-left content cell when visible rows exist.
- Exiting edit mode, whether by staging or cancel, MUST return focus to that same cell.
- Plain arrow keys MUST move the focused cell like a spreadsheet without changing the visible row set.
- Keyboard focus movement MUST keep the focused cell scrolled into view in the grid container.
- Arrow-key auto-repeat for focused-cell movement MUST be throttled enough to remain visually trackable (about 50ms minimum between moves).
- `Tab` and `Shift+Tab` with no editor open MUST move the focused cell one column right and left (`tabFocusedCell`), wrapping to the first column of the next row and the last column of the previous row. They walk the on-screen column order, the same columns as the arrow keys (read-only ones included), unlike the in-editor Tab, which walks editable columns in editing order, because outside an editor every visible cell is a stop. They MUST NOT open an editor, stage anything or change the selection. Holding the key is throttled like the arrow keys.
- They MUST only act while the key event targets the grid scroll container itself (`isGridScrollContainer`) and no rows are ticked and no cell range is selected. Anywhere else, including controls inside the grid such as the column headers and their tooltip triggers, inputs, dialogs and the rest of the page, Tab keeps the browser's behaviour. With a selection, Tab also keeps the browser's behaviour, so the toolbar's selection actions (delete, copy as, history) stay reachable from the keyboard without losing the selection; a Tab that moved the cell would have to clear it. `Ctrl`, `Alt` or `Cmd` with Tab are never taken.
- The grid MUST NOT trap the keyboard (WCAG 2.1.2): Tab past the very last cell and Shift+Tab before the very first are not taken, so the browser moves focus on (Tab to the column headers, Shift+Tab to the toolbar). Tab MUST mean the same whatever key came before it; there is no separate "leave the grid" mode. The focused cell is kept, so coming back into the grid carries on from it.
- `Enter` and `F2` MUST reopen the currently focused editable cell.
- Typing a printable character (not Space, which belongs to row selection) on a focused editable cell MUST open its editor with that character as the draft (`initialDraft`, used by text and number inputs), with the caret after it so further typing adds to it. To keep stray keystrokes out of cells, typing only starts an edit when the focused cell is inside the visible grid area and at least `TYPE_TO_EDIT_FOCUS_GRACE_MS` (300ms) after focus arrived in the grid from elsewhere (another control, tab or window).
- `Backspace` and `Delete` on a focused editable cell MUST open its editor with an empty draft under the same conditions as typing. They MUST NOT stage anything themselves: the cell is only emptied (to `NULL`, an empty string or the type's empty value, as the editor's hint says) once the user saves the edit the usual way (`Enter`, `Tab` or an interaction outside the editor), and `Escape` cancels it. `get-input.tsx` passes the empty draft to text and number inputs and `startEmpty` to the JSON, date and time inputs; pick-list editors (boolean, enum) open as usual.
- A close request for an editor that is no longer the active one MUST be ignored (`closePersistedEditor`, `closeInsertEditor`). After an editor closes, the grid takes focus back in a layout effect; the closing popover reads that as a dismissal and asks to close again, and running `flushSync` from inside that layout effect makes React log an error.
- `Shift` + arrow keys MUST start or extend grid cell selection from the focused cell when the target rows are persisted grid rows.
- Insert-row drafts MUST focus their first content cell when created.
- When filtering, sorting, or pagination changes the visible rows, focus MUST stay at the same screen coordinate and clamp to the nearest remaining row when needed.

## Persistence Contract

Existing-row cell edits MUST stage into table-scoped UI state before persistence:

- `ActiveTableView.handleCellInputSubmit` updates `tableUiState.stagedUpdates`.
- The rendered grid MUST merge staged updates over persisted rows so unsaved values stay visible.
- Staged existing-row saves MUST flow through `useActiveTableUpdateMany`, which writes one collection transaction and lets the collection choose `adapter.updateMany(...)` for multi-row batches or fall back to per-row `adapter.update(...)`.
- Insert-row drafts MUST use the same staged editor inputs and the same toolbar save/discard controls, with draft rows stored in `tableUiState.stagedRows`.
- Confirming a staged save MUST be a table-level modal flow that counts affected rows before invoking the shared batch persistence path.
- Discarding staged edits MUST be a table-level confirmation flow that counts affected staged cells before the staged rows and staged updates are cleared.

For bulk paste, value coercion is handled in table view before invoking update mutations. `getPastedCellValue` (`ui/studio/views/table/paste-cell-value.ts`) decides each cell's staged value: a cell where `editsAsBytes` holds for its persisted value MUST take pasted text only through `parseBytesDraft`, the same rule as the binary editor, and any other non-empty text is refused for that cell (PRS-2090), because staging it as a string would write the text's own bytes. Empty text (a copied NULL cell) and every other cell go through `coerceToValue` as before. Refused cells are skipped, like read-only cells, while the rest of the paste is staged. A paste shows at most one toast (`getPasteToast`): when any cell was refused it is an error toast that names the columns and the `\x` format (`getRefusedBytesPasteMessage`), with the count of staged rows as its description; otherwise it is the usual success toast, and a paste that staged and refused nothing shows none. Staged rows are counted the way `upsertStagedCellUpdate` stages them: a cell pasted with the value it already holds (`isSameCellValue`) is not a change, so a row whose pasted cells all match is not counted. It MUST stay a single toast, because Sonner stacks the newest toast in front and hides the text of the ones behind until the stack is hovered, so a separate success toast would cover the refusal (PRS-2577).

## Insert-Row Defaults Contract

Studio never invents a value for a column the user did not touch in an insert-row draft (PRS-1370):

- An untouched draft cell holds `undefined`. `getCell` MUST render it as what the database will do: `(default) <expression>` when `column.defaultValue` is set (`DefaultValueCell`, expression shortened and rendered as text), `NULL` when the column is nullable, otherwise `(required)` (`RequiredValueCell`). It MUST NOT render a placeholder value (`(empty string)`, `0`, `false`, `Date(0)`, `{}`).
- Insert-context editors MUST start an untouched cell empty (`prefillsRequiredPlaceholder` is false for `context === "insert"`), and emptying a cell MUST submit `undefined`, which returns it to untouched. That includes a cell holding an explicit `NULL` or `""`, which also shows as an empty input: emptying it after an edit submits `undefined`, while confirming it without an edit keeps the explicit value. Explicit `NULL` (nullable columns with a default) and explicit `""` (text editors) are separate actions (`InsertExplicitValueActions`, which hides an action that would not change the value and offers `""` only for `string` columns). `EnumInput` offers explicit `(NULL)` (nullable columns) and an untouched choice labelled `(default value)` or `(required)` (columns with a default, or NOT NULL), so a picked value can be taken back. Editors MUST label an untouched cell with what the database will do (`describeUntouchedInsertValue`: `(default value)`, `NULL` or `(required)`), and an explicit `NULL` as `NULL`.
- `applyTransformations({ context: "insert" })` MUST leave `undefined` values out of the statement and send every other value as entered: `null` is `NULL` and `""` is `""`. It MUST NOT add values for required columns. Update and filter paths keep their own empty-value rules (an `undefined` update change still sets the column to `DEFAULT`).
- Dialects without a `DEFAULT` keyword inside `VALUES` (SQLite) MUST NOT combine rows that touch different columns into one statement: `getInsertQueries` splits rows into runs with the same touched columns (one statement each, run in one transaction; when the executor has no `executeTransaction`, a save that needs several statements MUST be refused with nothing written) and writes an untouched row with `DEFAULT VALUES`.
- MySQL has no `RETURNING`, so it reads new rows back by primary key. A row whose primary key is neither entered nor `AUTO_INCREMENT` MUST be rejected before anything is written, with a message naming the key column. Rows whose keys are all entered go in as one multi-row `INSERT`. Several rows on an `AUTO_INCREMENT` table MUST be inserted in one transaction (`executeTransaction`) and read back by their generated values afterwards, so a row MySQL rejects leaves nothing behind. An executor without `executeTransaction` still inserts such rows one by one, as before. An error raised after the rows are committed (reading them back failed or returned another number of rows) MUST set `AdapterError.committed`; `useActiveTableInsert` then resolves instead of throwing, so the new-row drafts are cleared and the rows are read again, rather than staying staged for a second insert.
- Defaults that only Prisma Client applies are invisible to introspection; such columns show as `(required)`.

Do not call adapter persistence methods directly from input components.

## Interaction With Grid Selection

Editor open behavior MUST respect grid-level selection architecture:

- context-menu suppression and selection gestures must not accidentally open editors.
- Escape in edit context must close editor first (selection clearing follows selection architecture rules only when not editing).

See [`Architecture/selection.md`](selection.md) for selection mode constraints.

## Forbidden Patterns

- Inline editing widgets that bypass `WriteableCell` popover.
- Direct adapter mutations from input components.
- Duplicated datatype-input selection logic outside `get-input.tsx`.
- Persisting input draft values to URL params.

## Testing Requirements

Any change to edit behavior MUST include tests for:

- popover suppression/open/close behavior
- save/cancel keyboard semantics
- type-specific empty/default/null handling for changed inputs
- mutation handoff to update hook path

Relevant suites include grid interaction and input component tests; add new tests if coverage is missing.
