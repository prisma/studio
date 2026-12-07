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
- datetime -> `DateInput`
- time -> `TimeInput`
- boolean -> `BooleanInput`
- enum -> `EnumInput`
- numeric -> `NumericInput`
- fallback -> `RawInput`

Do not duplicate datatype branching in callers.

Every dispatched input MUST be wrapped by `ColumnTypeLabel` so the DB column type Studio believes the column has is surfaced inside the editor popover (see `Architecture/introspection.md` → "Cell Editor Type Label"). This makes schema drift visible instead of producing a silently wrong widget.

## Readonly And Writeability Rules

A cell is editable only when both are true:

- table-level writeability allows it (`canWriteToCell`)
- column is not autoincrement and not computed

Readonly behavior MUST be enforced in editor input props and save actions.

## Save/Cancel Contract

All inputs MUST expose save/cancel through `InputActions` + `usePopoverActions`.

Required semantics:

- Enter/Return (without shift) stages the current value.
- Tab stages the current value and opens the next editable cell to the right. At the end of a row, it MUST wrap to the left-most editable cell on the next row when one exists.
- `Cmd/Ctrl` + arrow keys stage the current value and move editing into the adjacent editable cell in that direction when one exists.
- Pointer/focus dismissal outside the editor MUST stage the current value before the popover closes when the input changed.
- Escape triggers cancel.
- The inline editor popover MUST keep the cancel action but MUST NOT expose a per-cell save button once table-level staging is enabled.
- Staging should only submit when value changed according to component rules.
- Empty value semantics (`NULL`, default, empty string) MUST be explicit and type-aware per input component.
- An input can reject a save (e.g. failed validation) by signalling `"block"` from its `onSave`: the editor stays open with focus intact, nothing is staged, and Tab/`Cmd`+arrow navigation does not move off the cell. Outside dismissal still closes the editor without staging.
- `NumericInput` (and numeric value coercion in paste/filter paths) MUST never stage `NaN`: a changed draft is only staged when it is a finite number, and any other non-empty text (including whitespace-only) MUST be rejected with a short validation message instead of being passed through as text or cleared to an empty value (PRS-1221: staging NaN reached PostgreSQL as NULL; raw text made SQLite affinity rules silently store TEXT). SQLite columns with date-like declared types (`date`, `datetime`, `timestamp`) are introspected with group `string` so they edit as text in the first place.

## Insert Row Defaults Contract

The insert row MUST NOT invent values for columns the user has not touched:

- An untouched column stages nothing: the grid previews `(default value)` when the column has a database default, `(required)` when it is NOT NULL without one, and the column is omitted from the `INSERT` statement so the database applies its own default.
- Clearing a previously edited cell on a column with a database default stages "no value": the `INSERT` emits the `DEFAULT` keyword (or omits the column where the dialect does not support the keyword in `VALUES`, as on SQLite), so the database default applies instead of `NULL` or an empty string.
- An explicitly typed empty string on a NOT NULL column without a default is still stored as an empty string. Nullable columns without a default store `NULL` instead — for them an empty draft and `NULL` are the same value.
- A required editor draft may be pre-filled with the type's placeholder (`0`, `false`, `{}`, `[]`): an untouched draft stages nothing, but a draft the user edited stages even when it equals the placeholder, so explicitly entering `0` on an insert row stores `0`.
- SQLite multi-row inserts inline the introspected default expression for rows that leave a default-having column untouched (Kysely would otherwise fill the missing key with `NULL`, since SQLite does not support the `DEFAULT` keyword in `VALUES`). String-form defaults (double-quoted strings, bare identifiers) are converted to single-quoted literals at introspection so they can be inlined as values.
- Columns that are NOT NULL without a database default are never pre-seeded with placeholders (`''`, `0`, `false`, `{}`, epoch): leaving them untouched makes the database reject the insert with its own constraint error instead of silently storing an invented value.
- An insert with no values at all compiles to a single-column `DEFAULT` insert, which fails loudly on tables that require a value.
- Client-side-only defaults (`ulid()`, `cuid()`, `nanoid()`, `uuid()` generated by the client rather than the database) are not database defaults: a database-connected tool cannot see or apply them, and such columns behave as required.

## Focused-Cell Contract

Table views MUST keep a shared focused-cell coordinate outside edit mode:

- Focus state lives separately from selection and staging state under `datagrid:${gridScope}:focused-cell`.
- Initial focus MUST land on the top-left content cell when visible rows exist.
- Exiting edit mode, whether by staging or cancel, MUST return focus to that same cell.
- Plain arrow keys MUST move the focused cell like a spreadsheet without changing the visible row set.
- Keyboard focus movement MUST keep the focused cell scrolled into view in the grid container.
- Arrow-key auto-repeat for focused-cell movement MUST be throttled enough to remain visually trackable (about 50ms minimum between moves).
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

For bulk paste, value coercion is handled in table view before invoking update mutations.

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
