import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clampFocusedCell,
  createGridTabExit,
  focusedCellsAreEqual,
  getFocusedCellScrollLeft,
  getInitialFocusedCell,
  isFocusedCellInView,
  isGridScrollContainer,
  moveFocusedCell,
  tabFocusedCell,
} from "./focused-cell";
import { HEADER_TOOLTIP_TRIGGER_ATTRIBUTE } from "./header-tooltip-trigger";

describe("focused-cell helpers", () => {
  it("returns the top-left content cell as the initial focus", () => {
    expect(
      getInitialFocusedCell({
        columnIds: ["id", "email", "created_at"],
        rowCount: 3,
      }),
    ).toEqual({
      columnId: "id",
      rowIndex: 0,
    });
  });

  it("returns null when the grid has no focusable cells", () => {
    expect(
      getInitialFocusedCell({
        columnIds: [],
        rowCount: 3,
      }),
    ).toBeNull();
    expect(
      getInitialFocusedCell({
        columnIds: ["id"],
        rowCount: 0,
      }),
    ).toBeNull();
  });

  it("clamps focused cells to the nearest visible row and column", () => {
    expect(
      clampFocusedCell({
        columnIds: ["id", "email"],
        focusedCell: {
          columnId: "missing",
          rowIndex: 9,
        },
        rowCount: 2,
      }),
    ).toEqual({
      columnId: "id",
      rowIndex: 1,
    });
  });

  it("moves focus one cell at a time and clamps at the edges", () => {
    const columnIds = ["id", "email", "created_at"];
    const rowCount = 2;

    expect(
      moveFocusedCell({
        columnIds,
        direction: "right",
        focusedCell: {
          columnId: "id",
          rowIndex: 0,
        },
        rowCount,
      }),
    ).toEqual({
      columnId: "email",
      rowIndex: 0,
    });

    expect(
      moveFocusedCell({
        columnIds,
        direction: "down",
        focusedCell: {
          columnId: "created_at",
          rowIndex: 1,
        },
        rowCount,
      }),
    ).toEqual({
      columnId: "created_at",
      rowIndex: 1,
    });
  });

  describe("tabFocusedCell", () => {
    const columnIds = ["id", "email", "created_at"];
    const tab = (columnId: string, rowIndex: number, backwards = false) =>
      tabFocusedCell({
        backwards,
        columnIds,
        focusedCell: { columnId, rowIndex },
        rowCount: 3,
      });

    it("moves one column right, or left when going backwards", () => {
      expect(tab("id", 1)).toEqual({ columnId: "email", rowIndex: 1 });
      expect(tab("email", 1, true)).toEqual({ columnId: "id", rowIndex: 1 });
    });

    it("wraps from the last column to the first column of the next row", () => {
      expect(tab("created_at", 1)).toEqual({ columnId: "id", rowIndex: 2 });
    });

    it("wraps from the first column to the last column of the previous row", () => {
      expect(tab("id", 1, true)).toEqual({
        columnId: "created_at",
        rowIndex: 0,
      });
    });

    it("returns null past the very last and before the very first cell, so the browser moves focus on", () => {
      expect(tab("created_at", 2)).toBeNull();
      expect(tab("id", 0, true)).toBeNull();
    });

    it("returns null when the grid has no cells", () => {
      expect(
        tabFocusedCell({
          backwards: false,
          columnIds: [],
          focusedCell: null,
          rowCount: 3,
        }),
      ).toBeNull();
      expect(
        tabFocusedCell({
          backwards: false,
          columnIds,
          focusedCell: null,
          rowCount: 0,
        }),
      ).toBeNull();
    });

    it("starts from the clamped cell when the focused cell is stale", () => {
      expect(
        tabFocusedCell({
          backwards: false,
          columnIds,
          focusedCell: { columnId: "dropped_column", rowIndex: 9 },
          rowCount: 3,
        }),
      ).toEqual({ columnId: "email", rowIndex: 2 });
    });
  });

  it("compares focused cells by coordinate", () => {
    expect(
      focusedCellsAreEqual(
        { columnId: "id", rowIndex: 0 },
        { columnId: "id", rowIndex: 0 },
      ),
    ).toBe(true);
    expect(
      focusedCellsAreEqual(
        { columnId: "id", rowIndex: 0 },
        { columnId: "email", rowIndex: 0 },
      ),
    ).toBe(false);
  });

  it("returns the scroll offset needed to keep the focused column in view", () => {
    expect(
      getFocusedCellScrollLeft({
        columnIds: ["id", "email", "created_at"],
        columnWidths: [120, 180, 220],
        currentScrollLeft: 0,
        focusedColumnId: "created_at",
        viewportWidth: 240,
      }),
    ).toBe(280);

    expect(
      getFocusedCellScrollLeft({
        columnIds: ["id", "email", "created_at"],
        columnWidths: [120, 180, 220],
        currentScrollLeft: 280,
        focusedColumnId: "id",
        viewportWidth: 240,
      }),
    ).toBe(0);

    expect(
      getFocusedCellScrollLeft({
        columnIds: ["id", "email", "created_at"],
        columnWidths: [120, 180, 220],
        currentScrollLeft: 120,
        focusedColumnId: "email",
        viewportWidth: 240,
      }),
    ).toBe(120);
  });
});

describe("isFocusedCellInView", () => {
  // A grid whose scroll area spans y 0-300 and x 0-400, with a 40px sticky
  // header and one row holding a left-pinned id cell, the focused name cell
  // and a right-pinned actions cell. Boxes are set per element because
  // happy-dom has no layout.
  function renderRow(args: {
    idWidth?: number;
    nameBox: { x: number; y: number };
  }) {
    document.body.innerHTML = `
      <div data-grid-scroll-container="true">
        <table>
          <thead><tr><th>id</th></tr></thead>
          <tbody>
            <tr>
              <td data-grid-visual-row-index="0" data-grid-column-id="id" style="left: 0px"></td>
              <td data-grid-visual-row-index="0" data-grid-column-id="name"></td>
              <td data-grid-visual-row-index="0" data-grid-column-id="actions" style="right: 0px"></td>
            </tr>
          </tbody>
        </table>
      </div>
    `;
    const setBox = (
      selector: string,
      box: { height: number; width: number; x: number; y: number },
    ) => {
      const element = document.querySelector<HTMLElement>(selector);

      if (!element) {
        throw new Error(`Missing ${selector}`);
      }

      element.getBoundingClientRect = () => DOMRect.fromRect(box);
    };

    setBox('[data-grid-scroll-container="true"]', {
      height: 300,
      width: 400,
      x: 0,
      y: 0,
    });
    // The sticky header cell stays at the top; the <thead> box itself scrolls
    // away with the rows, as it does in a real browser.
    setBox("thead th", { height: 40, width: 400, x: 0, y: 0 });
    setBox("thead", { height: 40, width: 400, x: 0, y: -500 });
    // Pinned cells stay stuck at the edges of the scroll area.
    setBox('td[data-grid-column-id="id"]', {
      height: 30,
      width: args.idWidth ?? 80,
      x: 0,
      y: args.nameBox.y,
    });
    setBox('td[data-grid-column-id="actions"]', {
      height: 30,
      width: 60,
      x: 340,
      y: args.nameBox.y,
    });
    setBox('td[data-grid-column-id="name"]', {
      height: 30,
      width: 100,
      ...args.nameBox,
    });
  }

  afterEach(() => {
    document.body.innerHTML = "";
  });

  const name = { columnId: "name", rowIndex: 0 };

  it("is true for a cell in the open part of the grid", () => {
    renderRow({ nameBox: { x: 120, y: 100 } });

    expect(isFocusedCellInView(name)).toBe(true);
  });

  it("is false for a cell scrolled fully underneath the sticky header", () => {
    renderRow({ nameBox: { x: 120, y: 5 } });

    expect(isFocusedCellInView(name)).toBe(false);
  });

  it("is true while part of the cell still shows below the header", () => {
    renderRow({ nameBox: { x: 120, y: 25 } });

    expect(isFocusedCellInView(name)).toBe(true);
  });

  it("is false for a cell scrolled fully behind a left-pinned column", () => {
    renderRow({ nameBox: { x: -30, y: 100 } });

    expect(isFocusedCellInView(name)).toBe(false);
  });

  it("is false for a cell scrolled fully behind a right-pinned column", () => {
    renderRow({ nameBox: { x: 345, y: 100 } });

    expect(isFocusedCellInView(name)).toBe(false);
  });

  it("is false when pinned columns cover the whole width of the grid", () => {
    // The left-pinned column reaches past the right-pinned one, so no
    // unpinned area is left, even though the cell box crosses both edges.
    renderRow({ idWidth: 350, nameBox: { x: 300, y: 100 } });

    expect(isFocusedCellInView(name)).toBe(false);
  });

  it("does not treat a pinned cell as hidden by its own column", () => {
    renderRow({ nameBox: { x: 120, y: 100 } });

    expect(isFocusedCellInView({ columnId: "id", rowIndex: 0 })).toBe(true);
  });

  it("is false when the cell is not rendered", () => {
    renderRow({ nameBox: { x: 120, y: 100 } });

    expect(isFocusedCellInView({ columnId: "name", rowIndex: 7 })).toBe(false);
  });
});

describe("grid Tab keyboard exit", () => {
  let grid: HTMLElement;
  let headerButton: HTMLElement;
  let editorInput: HTMLElement;

  beforeEach(() => {
    grid = document.createElement("div");
    grid.dataset.gridScrollContainer = "true";
    headerButton = document.createElement("button");
    grid.appendChild(headerButton);
    editorInput = document.createElement("input");
    document.body.append(grid, editorInput);
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  /** Sends a keydown through the exit, as its window capture listener does. */
  const keydown = (
    exit: ReturnType<typeof createGridTabExit>,
    key: string,
    target: HTMLElement,
    shiftKey = false,
  ) => {
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      key,
      shiftKey,
    });
    Object.defineProperty(event, "target", { value: target });
    exit.observe(event);
    return exit.letsTabThrough(event);
  };

  it("counts only the grid's scroll area itself, not a control inside it", () => {
    expect(isGridScrollContainer(grid)).toBe(true);
    expect(isGridScrollContainer(headerButton)).toBe(false);
    expect(isGridScrollContainer(editorInput)).toBe(false);
    expect(isGridScrollContainer(null)).toBe(false);
  });

  it("lets exactly one Tab through after Escape on the grid", () => {
    const exit = createGridTabExit();

    expect(keydown(exit, "Tab", grid)).toBe(false);
    expect(keydown(exit, "Escape", grid)).toBe(false);
    expect(keydown(exit, "Tab", grid)).toBe(true);
    expect(keydown(exit, "Tab", grid)).toBe(false);
  });

  it("keeps the way out open while Shift is pressed for Shift+Tab", () => {
    const exit = createGridTabExit();

    keydown(exit, "Escape", grid);
    keydown(exit, "Shift", grid, true);

    expect(keydown(exit, "Tab", grid, true)).toBe(true);
  });

  it("closes the way out on any other key or a pointer press", () => {
    const exit = createGridTabExit();

    keydown(exit, "Escape", grid);
    keydown(exit, "ArrowDown", grid);
    expect(keydown(exit, "Tab", grid)).toBe(false);

    keydown(exit, "Escape", grid);
    exit.cancel();
    expect(keydown(exit, "Tab", grid)).toBe(false);
  });

  it("does not open the way out for Escape aimed at an editor or a control", () => {
    const exit = createGridTabExit();

    keydown(exit, "Escape", editorInput);
    expect(keydown(exit, "Tab", grid)).toBe(false);

    keydown(exit, "Escape", headerButton);
    expect(keydown(exit, "Tab", grid)).toBe(false);
  });

  it("does not open the way out for Escape that closes a hovered header tooltip", () => {
    const exit = createGridTabExit();
    const tooltipTrigger = document.createElement("span");
    tooltipTrigger.setAttribute(HEADER_TOOLTIP_TRIGGER_ATTRIBUTE, "");
    tooltipTrigger.dataset.state = "delayed-open";
    headerButton.appendChild(tooltipTrigger);

    // Keyboard focus, and so the key's target, is still the grid.
    keydown(exit, "Escape", grid);
    expect(keydown(exit, "Tab", grid)).toBe(false);

    tooltipTrigger.dataset.state = "closed";
    keydown(exit, "Escape", grid);
    expect(keydown(exit, "Tab", grid)).toBe(true);
  });
});
