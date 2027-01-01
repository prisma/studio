# Column Header Controls Architecture

This document is normative for DataGrid column-header controls.

Column headers MUST use inline pin/sort controls in a compact overlay pill. Dropdown-based header controls are not allowed.

## Scope

This architecture governs:

- inline pin control behavior and visuals
- the inline column stats control (see [`column-stats.md`](column-stats.md))
- inline sort control behavior and visuals
- column resize handle geometry
- hover vs active visibility rules
- interaction contracts for pin/sort toggles

## Canonical Components

- [`ui/studio/grid/DataGridHeader.tsx`](../ui/studio/grid/DataGridHeader.tsx)
- [`ui/studio/grid/DataGridHeader.test.tsx`](../ui/studio/grid/DataGridHeader.test.tsx)
- [`ui/studio/views/table/ActiveTableView.tsx`](../ui/studio/views/table/ActiveTableView.tsx)

## Non-Negotiable Rules

- Header controls MUST be rendered inline in a tight, pill-shaped container on the right edge of the header.
- The controls pill MAY overlap header text and MUST NOT reflow header layout.
- Dropdown menus for pin/sort actions MUST NOT be used.

## Visibility Contract

- If neither pin nor sort is active for a column:
  - controls pill MUST be hidden by default
  - controls pill MUST fade in on header hover/focus
- If either pin or sort is active:
  - controls pill MUST remain visible even when the header is not hovered

## Pin Control Contract

- The pin control MUST use the existing pin icon.
- Active (pinned) state MUST render the icon in foreground/black.
- Inactive state MUST render the icon in muted grey.
- Clicking pin toggles:
  - unpinned -> left pinned
  - pinned -> unpinned
- When pinning or drag reordering repositions a column, the affected header and visible cells MUST animate into their new positions with CSS transform transitions so the user can track the movement instead of seeing an abrupt jump.

## Sort Control Contract

- The sort control MUST support exactly three stages:
  - `none -> asc -> desc -> none`
- Icon behavior:
  - active `asc`: up arrow in foreground/black
  - active `desc`: down arrow in foreground/black
  - inactive `none`: up arrow in muted grey
- Active sort icon MUST remain visible even when not hovering.

## Column Stats Control Contract

- The table view passes `loadColumnStats` to `DataGridHeader` only when the adapter implements `columnStats`. Without it (MySQL, SQLite, SQL view results) the stats button MUST NOT render.
- The stats button sits after pin and sort in the same pill, uses Lucide `ChartBar`, and follows the pin's visibility rules: hidden at rest, shown on header hover or focus, and a hover action on a pinned or sorted column.
- While its popover is open the whole pill MUST stay visible, so the popover keeps its anchor in view.
- Enter on the focused stats button MUST open the popover: the button stops Enter from reaching the table view's page-wide handler, which would otherwise open the focused cell's editor and prevent the click.

## Interaction Requirements

- Pin/sort button clicks MUST stop propagation so they do not interfere with column drag/resize interactions.
- Column resize handles MUST be centered on the real header boundary, not shifted inward from it.
- Column resize handles MUST expose a forgiving full-height hit target so resizing does not depend on pixel-perfect pointer placement.
- Narrowing a column MUST clip header content instead of letting metadata or labels force the column back open.
- Grid column sizing defaults MUST cap widths at 400px unless a column definition explicitly overrides that bound.
- Sort toggling MUST be deterministic and not rely on implicit menu order.
- Header drag reorder MUST be constrained within the current pinning zone (`left`, `center`, `right`).
- Dragging a pinned column over an unpinned column (or the reverse) MUST NOT preview a reorder and MUST NOT commit a reorder.
- While dragging across incompatible zones, the dragged header MUST continue to follow the pointer without reflowing other headers.
- If the pointer is released without a direct compatible drop target, drag resolution SHOULD use the last compatible hover target (or directional in-zone fallback) to avoid flaky no-op drops.
- The sticky top-left row-selection spacer header MUST remain above the pinned row-selector body cells while scrolling, so the corner header never gets occluded by the left selector column.

## Datatype Label Contract

- The datatype label next to the column name MUST come from `describeColumnType` in [`ui/lib/datatype-display.ts`](../ui/lib/datatype-display.ts); header cells MUST NOT pick between `datatype.affinity` and `datatype.name` themselves.
- The label MUST be the declared type (`datatype.name`, via `formatDatatypeName`), rendered lowercase with CSS like every other dialect.
- The label MUST only take the width the column name leaves over (`flex-1`, flex-basis 0), so a long declared type truncates before the column name does.
- Whether the type gets a tooltip, and what it says, MUST come from `getColumnTypeTooltip` in the same file. A tooltip appears only when it adds information the label can't show:
  - the affinity differs from the declared type (SQLite: `datetime` -> `NUMERIC`): the declared type exactly as introspected plus `SQLite affinity: <AFFINITY>`;
  - the label is cut off (every dialect, measured with `useIsTruncated` in [`ui/hooks/use-is-truncated.ts`](../ui/hooks/use-is-truncated.ts)): the full type;
  - the column name is cut off too: the name as well;
  - any combination: one tooltip with every line that applies.

  A header whose name and type fit and that has no differing affinity MUST NOT get a tooltip.

- A column with no declared type (SQLite allows untyped columns) MUST fall back to its affinity as the label, with a tooltip saying it has no declared type.
- SQL view result columns set `affinity` to their inferred type name, so they only get a tooltip when the label is cut off.
- The column name and type together MUST be the standard ShadCN `Tooltip` trigger. A cut-off type sits at the header's right edge, where the controls pill covers it on hover, so the name is what a pointer can reach. Its open delay is 500 ms, so a pointer passing over the header on its way elsewhere does not open it; the header icons keep 120 ms. Radix requests to open while there is nothing to show MUST be ignored, so a tooltip never opens later without a new hover or focus.
- Tooltip names and types come from the database and can be any length, so they MUST wrap and clamp (`max-w-80`, `break-all`, `line-clamp-3` for the name, `line-clamp-6` for the type; icon tooltips such as a foreign key target use `break-words`) and MUST be rendered as text, never as HTML.
- Embedders targeting non-technical audiences MAY hide inline column type labels (`chrome.columnTypes: false`) or PK, FK, auto-increment, and computed header icons (`chrome.columnBadges: false`; the required `*` indicator stays visible). When `chrome.columnTypes` is `false`, a truncated column header MUST still show its full column name in a tooltip and MUST NOT render a `"No declared type"` line.

## Keyboard Access Contract

- Every header detail shown in a tooltip MUST also be reachable with Tab. The key, foreign key, auto-increment, computed and required icons are tab stops with `role="img"` and a short `aria-label` (`Primary key`, `Foreign key`, `Auto-increment`, `Computed`, `Required`), and their tooltip opens on focus. The labels stay short because the header cell is a `role="button"` drag handle whose spoken name includes them; longer explanations (the foreign key target, what "required" means) belong in the tooltip.
- The name-and-type trigger MUST be a tab stop only while it has a tooltip, so headers without hidden information add no tab stops.
- Escape that closes a header tooltip MUST only dismiss it and MUST NOT clear the cell selection, whether the tooltip was opened by focus or by hovering. The triggers carry `data-header-tooltip-trigger` ([`ui/studio/grid/header-tooltip-trigger.ts`](../ui/studio/grid/header-tooltip-trigger.ts)). The grid's page-wide Escape handler skips only presses that `watchHeaderTooltipEscapes` (a window capture listener, which runs before Radix closes the tooltip) saw close an open one; the next Escape clears the selection as usual. The key MUST NOT be stopped, because dnd-kit cancels a column drag on Escape from a `document` listener, and a drag can start on a trigger.
- Focus MUST be visible with a subtle inset ring (`focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring`); the header clips anything drawn outside its content.
- Tooltips do not open on touch (Radix tooltips ignore touch by design); touch access is out of scope for header details.

## Testing Requirements

Changes to header controls MUST include test coverage for:

- hidden-on-idle / visible-on-hover class behavior
- always-visible behavior when pin or sort is active
- pin toggle behavior for pinned and unpinned columns
- CSS transition motion when pinning or drag reordering repositions a column
- sort cycle behavior for `none`, `asc`, and `desc`
- centered full-height resize handle geometry
- shrink-safe header content that clips instead of forcing width
- sticky corner-header layering above pinned selector cells
- declared-type labels, affinity tooltips only when the affinity differs, and the untyped-column fallback (unit tests plus `e2e/sqlite-declared-types.e2e.ts` against `pnpm demo:sqlite`)
- the stats button appearing only with a stats loader, reading statistics once per open, and opening with Tab and Enter (unit tests plus `e2e/column-stats.e2e.ts`)
- full-type tooltips for cut-off labels in each dialect, the column name when it is cut off too, no tooltip or tab stop for headers that fit, keyboard access to every header tooltip, and Escape leaving the cell selection alone (unit tests plus `e2e/header-type-tooltips.e2e.ts` against the Postgres demo, including the SQL view)
