# Selection Architecture

This document is normative for Studio grid selection behavior. New selection features MUST follow these rules and MUST use the existing state machine + TanStack DB integration.

## Goals

- Keep exactly one active selection mode at any time.
- Make transitions explicit and type-checked.
- Keep selection state centralized in TanStack DB-backed UI state.
- Prevent regressions when switching tables/scopes.

## Source Of Truth

Selection state MUST be stored in a single value:

- Key: `datagrid:${gridScope}:selection-state`
- Storage hook: `useUiState<GridSelectionMachineState>(...)`
- `gridScope`: `selectionScopeKey ?? "__default__"`

Selection MUST NOT be split across multiple independent UI state keys (for example separate persisted `selectionStart`/`selectionEnd`).
Focused-cell state is related but separate UI state and MUST NOT be folded into the selection machine. Focus lives at `datagrid:${gridScope}:focused-cell` and acts as the keyboard anchor that can seed `cell.select` transitions.

## State Model

The only allowed selection states are:

```ts
type GridSelectionMachineState =
  | { mode: "none" }
  | { mode: "cell"; start: GridCellCoordinate; end: GridCellCoordinate }
  | { mode: "row"; rowIds: string[] };
```

Invariants:

- `mode: "none"` means no active selection.
- `mode: "cell"` means rectangular cell-range selection only.
- `mode: "row"` means row-selection mode only.
- Cell and row modes MUST NOT be active simultaneously.
- `rowIds` MUST be normalized (`trim`, non-empty, de-duplicated) before being stored.

## Events And Transitions

All updates MUST go through `transitionGridSelectionMachine(state, event)`.

Allowed events:

- `cell.select { start, end }`
- `cell.clear`
- `row.select { rowIds }`
- `row.clear`
- `escape`
- `reset`

Transition rules:

- `cell.select` enters/replaces cell mode.
- `row.select` enters/replaces row mode.
- `cell.clear` clears only cell mode; other modes remain unchanged.
- `row.clear` clears only row mode; other modes remain unchanged.
- `escape` clears all selection and goes to `none`.
- `reset` clears all selection and goes to `none`.

Do not implement ad-hoc branching that bypasses these transitions.

## Derived Reads (Required Selectors)

Consumers MUST derive behavior from selectors in `selection-state-machine.ts`:

- `getCellSelectionRange(state)`
- `getCellSelectionAnchor(state)`
- `getCellSelectionFocus(state)`
- `getSelectedRowIds(state)`
- `hasRowSelectionMode(state)`
- `hasAnySelection(state)`

For React Table row selection mapping, use:

- `rowSelectionStateToIds(rowSelectionState)`
- `rowIdsToRowSelectionState(rowIds)`

Consumers SHOULD NOT reimplement these conversions locally.

## DataGrid Integration Contract

`DataGrid.tsx` MUST follow these rules:

- Persist selection through `useUiState(...selection-state...)`.
- Update selection only by dispatching machine events via `setSelectionState((prev) => transitionGridSelectionMachine(prev, event))`.
- Keep React Table row selection and machine row mode synchronized.
- Entering row selection mode MUST clear cell selection.
- Entering/expanding cell selection MUST clear row selection mode when needed.
- `Escape` MUST clear active selection mode(s), except when an editable element is focused.
- Table/scope changes (pagination, column set, `selectionScopeKey`) MUST reset selection to `none`.

## Required Update Pattern

Use this write pattern everywhere:

```ts
setSelectionState((previous) =>
  transitionGridSelectionMachine(previous, {
    type: "cell.select",
    start,
    end,
  }),
);
```

Do not mutate selection objects in place and do not assign custom shape variants.

## Required Read Pattern (TanStack DB)

Read persisted selection through `useUiState` and selectors:

```ts
const [selectionState] = useUiState<GridSelectionMachineState>(
  `datagrid:${gridScope}:selection-state`,
  GRID_SELECTION_MACHINE_INITIAL_STATE,
);

const range = getCellSelectionRange(selectionState);
const selectedRowIds = getSelectedRowIds(selectionState);
```

Because `useUiState` is backed by a TanStack DB local collection (`uiLocalStateCollection`), selection reads are live and shared by components using the same key.

## Mode Ownership Rules

- Text-selection mode (native browser selection) is not stored in the machine.
- Focused-cell state is not selection mode. It may exist while selection mode is `none`, and `Shift` + arrow selection may use that focused cell as the starting anchor.
- As soon as interaction commits to grid cell-range selection, machine mode MUST become `cell`.
- As soon as interaction commits to row selection, machine mode MUST become `row`.
- At any commit point, there MUST be only one active mode in UI and state.

## Cell Range Column Order

- A cell coordinate's `columnIndex` is the column's position in the order the grid displays: left-pinned columns, then center columns, then right-pinned columns, without the row selector (`__ps_select`). `DataGrid` builds this list (`selectableColumnIds`) from `getLeftVisibleLeafColumns()`, `getCenterVisibleLeafColumns()` and `getRightVisibleLeafColumns()`.
- Do not use `table.getVisibleLeafColumns()` for selection: in TanStack Table 8 it ignores pinning, so a pinned column would sit at its definition position in ranges while being drawn first.
- Every consumer of a cell range uses the same list: range rendering (`isCellInRange`), Shift+Arrow, drag, Shift-click, Cmd/Ctrl+A, Cmd/Ctrl+Shift+Arrow, copy (`buildClipboardText`) and paste (`buildPasteChanges`). The table view's focused-cell navigation and selection export (`getSelectionExportColumnIds` in `ActiveTableView`) build the same pinned-first order from the grid's column order and pinning state.
- Pinning or unpinning a column changes this list, so it resets the selection like any other column-set change.

## Cell Range Keyboard And Pointer Shortcuts

- Shift-click on a cell selects the block from the active cell to the clicked cell: the start of the current cell range, or else the focused cell. Focus stays on the starting cell, like a spreadsheet.
- Cmd/Ctrl+A selects every cell on the loaded page once the grid is in use (a cell has focus or something is selected); otherwise the browser keeps the shortcut. It selects cells, not rows, so it can be copied but never enables row actions such as delete.
- Cmd/Ctrl+Shift+Arrow extends the cell range to the edge of the loaded rows or columns in that direction and moves focus there so it stays in view.
- A plain click (no Shift) outside the current cell range clears the range at mousedown (`cell.clear`), not in the cell's `click` handler, because a browser can drop the `click` after a drag and leave a stale range for the next paste. The clicked cell is only focused, keeping focused-cell state separate from selection mode. A plain click inside the range keeps it.
- Paste targets the cell range. With no range and no row selection, it targets the focused cell, under the same focus rules as typing to edit (`isKeyboardFocusInGrid` and `isFocusedCellInView` in `focused-cell.ts`), only when `canWriteToCell` allows that cell, and only for a single-value clipboard (a 1x1 matrix from `parseClipboardMatrix`), so it never spreads into cells the user didn't select. Otherwise paste does nothing. Focused cells on staged insert rows are outside the grid's rows, so they get no fallback.
- Pasting into a selection that would change more than `LARGE_PASTE_CELL_COUNT` (20) writable cells asks for confirmation first (`usePasteConfirmation` in the table view), because a single copied value fills the whole selection.

## Clipboard Text Format

- Copy and paste use tab-separated text with spreadsheet quoting: `buildClipboardText` writes each value through `toClipboardField`, and `parseClipboardMatrix` reads clipboard text back into rows of cells. Both live in `ui/studio/grid/cell-selection.ts`, so the table view and the SQL view, and the keyboard and the cell's right-click Copy, share them.
- A copied value is quoted (wrapped in `"` with every `"` doubled) only when it contains a tab, `\n` or `\r`, or when it starts with `"` and the value alone doesn't show it reads back as plain text: `readQuotedField` on the value must return `"plain"` (it closes with a quote followed by more text, like `"a" b`, or closes at its end with nothing inside that needed quotes, like `"hello"`). A value that would read as a quoted field (`"say ""hi"""`), or whose quote is still open at its end (`"hello`, `"a""`), is quoted, because in a multi-cell copy that open quote would run on and swallow the next cells. Every other value, JSON included, is copied as it is, because quoting `{"a":1}` would paste `"{""a"":1}"` into an editor.
- A pasted field is read as a quoted field only when it starts with `"`, its closing `"` is followed by a tab, a line break or the end of the text, and it contains a tab, a line break or a doubled quote. These are the only fields spreadsheets quote. Inside it, tabs and line breaks (`\r` included) belong to the value and `""` is one `"`. Any other text is read as before: it keeps its quotes, and a quote that never closes or closes mid-field cuts nothing short and merges no cells. Outside quoted fields `\r` is dropped, so `\r\n` rows read like `\n` rows, and one line break at the end adds no empty row.
- The search for a closing quote stops at the first quote that isn't doubled, so a field that is not a quoted field is given up on at the next quote and a paste is read in time proportional to its length, even with many unclosed quotes.

## Copying Empty Values

- The clipboard text getters in `DataGrid` (focused cell, cell range, selected rows) and `buildSerializedSelectionExport` in `SelectionExportMenu` return `null` when there is nothing to copy, and a string otherwise. "Nothing to copy" includes a cell range or export that no longer covers any row, for example a range kept from an earlier, longer SQL result.
- An empty-string or NULL cell serializes to `""` (`stringifyCellValue`). That is a value to copy, not "nothing": copy handlers check `text == null`, never `!text`, so an empty cell still calls `preventDefault()` and replaces the clipboard. Returning early would let the browser's native copy run with nothing selected, which leaves the previous clipboard content in place.
- Selected rows always keep one line each, even when every cell in the row is empty, so in a one-column grid pasted values land on the right rows.
- The focused cell is an implicit copy target: keyboard copy uses it only while keyboard focus is in the grid or on the page itself (`document.body`), never while focus is on another control such as a toolbar button, the sidebar or a dialog. Explicit selections (cell ranges, selected rows) copy wherever focus is, unless it is in an editable element or there is a native text selection.
- The window `copy` listener is only attached while the grid has a focused cell, a cell range or selected rows.

## Row Selector Column

- The grid owns the row-selector (`__ps_select`) cell's content: `DataGrid` renders a decorative `Checkbox` marker into it, so every view gets the same marker without defining it in its column defs.
- The marker is non-interactive (`aria-hidden`, `tabIndex={-1}`, `pointer-events-none`). The cell's pointer handlers stay the only input path, and they go through the row transitions above.
- The header selector cell shows the same marker: checked when every visible row is selected, indeterminate when some are, empty when none are. Clicking it clears row mode when any row is selected, and selects all rows otherwise.
- A plain click on an unticked row selects only that row (replacing any selection) and can drag to select a range, which also replaces the selection. A plain click on a ticked row unticks just that row, but a drag that starts there selects the dragged range instead (replacing the selection), like a spreadsheet.
- Cmd/Ctrl-click adds or removes just that row and may start a drag that repeats it over a range.
- Shift-click selects every row from the range anchor to the clicked row. The anchor (`rowRangeAnchorRef`) survives mouseup, unlike the drag anchor, and stores the selection to keep beside the range (`base`), so a second Shift-click replaces the range instead of growing it while rows picked with Cmd/Ctrl-click stay selected. `rowRangeEndRef` remembers the far end of the range.
- Keyboard row selection is a capture-phase `keydown` listener in `DataGrid`, so the table view's Shift+Arrow cell selection doesn't also run: Shift+Space selects the focused cell's row (setting the anchor), Shift+Up/Down moves the range end by one row, and Cmd/Ctrl+Shift+Up/Down moves it to the first or last loaded row. Focus stays on the cell where the range started.
- Selection is exposed to assistive tech without making the marker interactive: the checkbox stays `aria-hidden`, each selector cell carries visually hidden text ("Selected" / "Not selected"), the selector header is named "Row selection", and `DataGrid` renders one polite `role="status"` region (`data-row-selection-status`) that announces the selected-row count after each change. The grid is a plain `<table>`, so `aria-selected` on rows is not used.
- A drag is applied on top of the selection as it stood right after the press (`rowSelectionDragBaseRef`, empty for a plain press, which replaces the selection). With Cmd/Ctrl the drag repeats what the click did (`rowSelectionDragModeRef`): a click that ticks a row adds the dragged range, a click that unticks one removes it. Shift-click never starts a drag.
- When the grid's set of row ids changes (for example a new SQL result), any row drag in progress is cancelled, because its saved base and anchor refer to the old rows.

## Testing Requirements

Any change to selection behavior MUST update tests in both layers:

- Pure state-machine tests (`selection-state-machine.test.ts`):
  - Must verify transitions and invariants without browser dependencies.
- Grid interaction tests (`DataGrid.interactions.test.tsx` and related suites):
  - Must verify pointer/keyboard/context-menu behavior and synchronization with row selection.

New transition types or mode semantics MUST be added to state-machine tests first, then wired into UI behavior.

## Forbidden Patterns

- Multiple persisted selection keys for the same grid scope.
- Direct state assignment that bypasses `transitionGridSelectionMachine`.
- Mixed cell + row selection rendering in a single frame/state.
- Duplicated conversion logic for row-selection maps and row-id arrays.

## Migration Rule

If selection requirements expand, evolve the machine by adding typed events/states and exhaustive handling (`assertNever`). Do not add one-off flags in `DataGrid` to represent new modes.
