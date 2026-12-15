import { isHeaderTooltipOpen } from "./header-tooltip-trigger";

export interface GridFocusedCell {
  columnId: string;
  rowIndex: number;
}

export type GridFocusedCellDirection = "down" | "left" | "right" | "up";

export function getInitialFocusedCell(args: {
  columnIds: string[];
  rowCount: number;
}): GridFocusedCell | null {
  const { columnIds, rowCount } = args;
  const firstColumnId = columnIds[0];

  if (!firstColumnId || rowCount <= 0) {
    return null;
  }

  return {
    columnId: firstColumnId,
    rowIndex: 0,
  };
}

export function clampFocusedCell(args: {
  columnIds: string[];
  focusedCell: GridFocusedCell | null;
  rowCount: number;
}): GridFocusedCell | null {
  const { columnIds, focusedCell, rowCount } = args;

  if (rowCount <= 0 || columnIds.length === 0) {
    return null;
  }

  if (!focusedCell) {
    return getInitialFocusedCell(args);
  }

  const columnId = columnIds.includes(focusedCell.columnId)
    ? focusedCell.columnId
    : columnIds[0];

  if (!columnId) {
    return null;
  }

  return {
    columnId,
    rowIndex: clamp(focusedCell.rowIndex, 0, rowCount - 1),
  };
}

export function moveFocusedCell(args: {
  columnIds: string[];
  direction: GridFocusedCellDirection;
  focusedCell: GridFocusedCell | null;
  rowCount: number;
}): GridFocusedCell | null {
  const clampedCell = clampFocusedCell(args);

  if (!clampedCell) {
    return null;
  }

  const columnIndex = args.columnIds.indexOf(clampedCell.columnId);

  if (columnIndex === -1) {
    return clampedCell;
  }

  switch (args.direction) {
    case "up":
      return {
        ...clampedCell,
        rowIndex: clamp(clampedCell.rowIndex - 1, 0, args.rowCount - 1),
      };
    case "down":
      return {
        ...clampedCell,
        rowIndex: clamp(clampedCell.rowIndex + 1, 0, args.rowCount - 1),
      };
    case "left":
      return {
        ...clampedCell,
        columnId:
          args.columnIds[clamp(columnIndex - 1, 0, args.columnIds.length - 1)]!,
      };
    case "right":
      return {
        ...clampedCell,
        columnId:
          args.columnIds[clamp(columnIndex + 1, 0, args.columnIds.length - 1)]!,
      };
  }
}

/**
 * The cell Tab (or Shift+Tab, when `backwards`) moves the focused cell to,
 * like a spreadsheet: one column right (left), wrapping to the first (last)
 * column of the next (previous) row. Null past the very last cell or before
 * the very first one, so the browser can move keyboard focus out of the grid.
 */
export function tabFocusedCell(args: {
  backwards: boolean;
  columnIds: string[];
  focusedCell: GridFocusedCell | null;
  rowCount: number;
}): GridFocusedCell | null {
  const { backwards, columnIds, rowCount } = args;
  const clampedCell = clampFocusedCell(args);

  if (!clampedCell) {
    return null;
  }

  const lastColumnIndex = columnIds.length - 1;
  const columnIndex = columnIds.indexOf(clampedCell.columnId);
  const nextColumnIndex = columnIndex + (backwards ? -1 : 1);

  if (nextColumnIndex >= 0 && nextColumnIndex <= lastColumnIndex) {
    return { ...clampedCell, columnId: columnIds[nextColumnIndex]! };
  }

  const nextRowIndex = clampedCell.rowIndex + (backwards ? -1 : 1);

  if (nextRowIndex < 0 || nextRowIndex >= rowCount) {
    return null;
  }

  return {
    columnId: columnIds[backwards ? lastColumnIndex : 0]!,
    rowIndex: nextRowIndex,
  };
}

const GRID_SCROLL_CONTAINER_SELECTOR = '[data-grid-scroll-container="true"]';
const MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "Shift"]);

/**
 * Whether `target` is a grid's scroll area itself, which is where keyboard
 * focus sits while the user moves between cells. A control inside the grid,
 * such as a column header button, does not count.
 */
export function isGridScrollContainer(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.matches(GRID_SCROLL_CONTAINER_SELECTOR)
  );
}

/**
 * The keyboard way out of a grid that moves its focused cell with Tab, so the
 * grid is never a keyboard trap: Escape on the grid lets the next Tab or
 * Shift+Tab go to the browser, which moves focus on as usual. Any other key,
 * or a pointer press, cancels it.
 *
 * `observe` must see every keydown, from a capture listener on the window
 * that stays registered: the grid's own key handler is re-registered when an
 * Escape clears a selection, and a listener removed during an event never
 * sees it.
 */
export function createGridTabExit() {
  let isArmed = false;
  const tabsLetThrough = new WeakSet<KeyboardEvent>();

  return {
    cancel() {
      isArmed = false;
    },
    /** Whether this Tab keydown must go to the browser. */
    letsTabThrough(event: KeyboardEvent): boolean {
      return tabsLetThrough.has(event);
    },
    observe(event: KeyboardEvent) {
      if (event.key === "Escape") {
        // Escape that closes a cell editor or a menu is aimed at that, not
        // at the grid, and one that closes a hovered header tooltip only
        // closes the tooltip, so neither opens the way out.
        isArmed = isGridScrollContainer(event.target) && !isHeaderTooltipOpen();
        return;
      }

      // Holding Shift for Shift+Tab sends its own keydown first.
      if (MODIFIER_KEYS.has(event.key)) {
        return;
      }

      if (event.key === "Tab" && isArmed) {
        tabsLetThrough.add(event);
      }

      isArmed = false;
    },
  };
}

export function getFocusedCellScrollLeft(args: {
  columnIds: string[];
  columnWidths: number[];
  currentScrollLeft: number;
  focusedColumnId: string;
  viewportWidth: number;
}): number {
  const {
    columnIds,
    columnWidths,
    currentScrollLeft,
    focusedColumnId,
    viewportWidth,
  } = args;
  const sanitizedScrollLeft = Math.max(0, currentScrollLeft);
  const sanitizedViewportWidth = Math.max(0, viewportWidth);
  const columnIndex = columnIds.indexOf(focusedColumnId);

  if (columnIndex === -1 || sanitizedViewportWidth <= 0) {
    return sanitizedScrollLeft;
  }

  let columnStart = 0;

  for (let index = 0; index < columnIndex; index += 1) {
    columnStart += Math.max(0, columnWidths[index] ?? 0);
  }

  const columnWidth = Math.max(0, columnWidths[columnIndex] ?? 0);
  const columnEnd = columnStart + columnWidth;
  const visibleStart = sanitizedScrollLeft;
  const visibleEnd = visibleStart + sanitizedViewportWidth;

  if (columnStart < visibleStart) {
    return columnStart;
  }

  if (columnEnd > visibleEnd) {
    return Math.max(0, columnEnd - sanitizedViewportWidth);
  }

  return sanitizedScrollLeft;
}

export function focusedCellsAreEqual(
  left: GridFocusedCell | null,
  right: GridFocusedCell | null,
): boolean {
  if (left === right) {
    return true;
  }

  if (!left || !right) {
    return false;
  }

  return left.columnId === right.columnId && left.rowIndex === right.rowIndex;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Whether keyboard focus is inside a grid's scroll container. Typing to edit
 * and pasting into the focused cell only act while it is.
 */
export function isKeyboardFocusInGrid(): boolean {
  return (
    document.activeElement?.closest('[data-grid-scroll-container="true"]') !=
    null
  );
}

/**
 * Whether the focused cell (by visual row index) is visible in its grid: some
 * part of it lies inside the scroll area and is not covered by the sticky
 * header or by pinned columns (sticky cells with an inline `left`/`right`).
 */
export function isFocusedCellInView(focusedCell: GridFocusedCell): boolean {
  const cell = document.querySelector<HTMLElement>(
    `td[data-grid-visual-row-index="${focusedCell.rowIndex}"][data-grid-column-id="${CSS.escape(focusedCell.columnId)}"]`,
  );
  const scrollContainer = cell?.closest<HTMLElement>(
    '[data-grid-scroll-container="true"]',
  );

  if (!cell) {
    return false;
  }

  const cellRect = cell.getBoundingClientRect();
  // The grid's own scroll area, or the window when there is none.
  const containerRect = scrollContainer?.getBoundingClientRect() ?? {
    bottom: window.innerHeight,
    left: 0,
    right: window.innerWidth,
    top: 0,
  };
  const { bottom } = containerRect;
  let { left, right, top } = containerRect;

  // Rows scroll underneath the sticky header. The header cells stick, not
  // the <thead> box, which scrolls away with the rows.
  const headerCell = scrollContainer?.querySelector("thead th");

  if (headerCell) {
    top = Math.max(top, headerCell.getBoundingClientRect().bottom);
  }

  // Unpinned cells scroll underneath the row's pinned cells.
  if (!isPinnedCell(cell)) {
    for (const sibling of cell.parentElement?.children ?? []) {
      if (!(sibling instanceof HTMLElement) || sibling === cell) {
        continue;
      }

      if (sibling.style.left !== "") {
        left = Math.max(left, sibling.getBoundingClientRect().right);
      } else if (sibling.style.right !== "") {
        right = Math.min(right, sibling.getBoundingClientRect().left);
      }
    }
  }

  // Pinned columns or the header can cover the whole scroll area.
  if (left >= right || top >= bottom) {
    return false;
  }

  return (
    cellRect.bottom > top &&
    cellRect.top < bottom &&
    cellRect.right > left &&
    cellRect.left < right
  );
}

function isPinnedCell(cell: HTMLElement): boolean {
  return cell.style.left !== "" || cell.style.right !== "";
}
