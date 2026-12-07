import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WriteableCell } from "./WriteableCell";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  delete document.body.dataset.studioSuppressCellOpenUntil;
});

describe("WriteableCell", () => {
  it("selects on a single click and opens the editor only on double-click, like a spreadsheet", () => {
    const onRequestOpen = vi.fn();
    const onClick = vi.fn();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <table>
          <tbody>
            <tr>
              <WriteableCell
                cellComponent={<span>Acme Labs</span>}
                containerProps={{ onClick }}
                inputComponent={<div data-testid="editor-input">editor</div>}
                isEditorOpen={false}
                linkComponent={null}
                onRequestOpen={onRequestOpen}
              />
            </tr>
          </tbody>
        </table>,
      );
    });

    const cell = container.querySelector("td");

    if (!(cell instanceof HTMLTableCellElement)) {
      throw new Error("Could not find writable cell");
    }

    act(() => {
      cell.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
        }),
      );
    });

    // A click still reaches the grid (focus and selection) but does not edit.
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onRequestOpen).not.toHaveBeenCalled();

    act(() => {
      cell.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          cancelable: true,
          button: 0,
        }),
      );
    });

    expect(onRequestOpen).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="editor-input"]')).toBeNull();

    act(() => {
      root.unmount();
    });
  });

  it("opens the editor when clicking a cell that was already focused", () => {
    function renderCell(isFocused: boolean) {
      const onRequestOpen = vi.fn();
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);

      act(() => {
        root.render(
          <table>
            <tbody>
              <tr>
                <WriteableCell
                  cellComponent={<span>Acme Labs</span>}
                  containerProps={{ "data-focused": isFocused || undefined }}
                  inputComponent={<div>editor</div>}
                  isEditorOpen={false}
                  linkComponent={null}
                  onRequestOpen={onRequestOpen}
                />
              </tr>
            </tbody>
          </table>,
        );
      });

      const cell = container.querySelector("td");

      if (!(cell instanceof HTMLTableCellElement)) {
        throw new Error("Could not find writable cell");
      }

      act(() => {
        cell.dispatchEvent(
          new MouseEvent("mousedown", {
            bubbles: true,
            cancelable: true,
            button: 0,
          }),
        );
        cell.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            button: 0,
          }),
        );
      });

      act(() => {
        root.unmount();
      });

      return onRequestOpen;
    }

    expect(renderCell(false)).not.toHaveBeenCalled();
    expect(renderCell(true)).toHaveBeenCalledTimes(1);
  });

  it("does not open the editor on a Shift, Cmd/Ctrl or Alt double-click", () => {
    const onRequestOpen = vi.fn();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <table>
          <tbody>
            <tr>
              <WriteableCell
                cellComponent={<span>Acme Labs</span>}
                inputComponent={<div>editor</div>}
                isEditorOpen={false}
                linkComponent={null}
                onRequestOpen={onRequestOpen}
              />
            </tr>
          </tbody>
        </table>,
      );
    });

    const cell = container.querySelector("td")!;
    const doubleClick = (init: MouseEventInit) =>
      act(() => {
        cell.dispatchEvent(
          new MouseEvent("dblclick", {
            bubbles: true,
            button: 0,
            cancelable: true,
            ...init,
          }),
        );
      });

    doubleClick({ shiftKey: true });
    doubleClick({ metaKey: true });
    doubleClick({ ctrlKey: true });
    doubleClick({ altKey: true });
    expect(onRequestOpen).not.toHaveBeenCalled();

    doubleClick({});
    expect(onRequestOpen).toHaveBeenCalledTimes(1);

    act(() => {
      root.unmount();
    });
  });

  it("does not request opening while interaction suppression is active", () => {
    const onRequestOpen = vi.fn();
    document.body.dataset.studioSuppressCellOpenUntil = String(
      Date.now() + 5_000,
    );

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <table>
          <tbody>
            <tr>
              <WriteableCell
                cellComponent={<span>Acme Labs</span>}
                inputComponent={<div data-testid="editor-input">editor</div>}
                isEditorOpen={false}
                linkComponent={null}
                onRequestOpen={onRequestOpen}
              />
            </tr>
          </tbody>
        </table>,
      );
    });

    const cell = container.querySelector("td");

    if (!(cell instanceof HTMLTableCellElement)) {
      throw new Error("Could not find writable cell");
    }

    act(() => {
      cell.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          cancelable: true,
          button: 0,
        }),
      );
    });

    expect(onRequestOpen).not.toHaveBeenCalled();

    act(() => {
      root.unmount();
    });
  });

  it("renders editor input only for the active/open writable cell", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <table>
          <tbody>
            <tr>
              <WriteableCell
                cellComponent={<span>Acme Labs</span>}
                inputComponent={<div data-testid="editor-input">editor</div>}
                isEditorOpen={true}
                linkComponent={null}
              />
            </tr>
          </tbody>
        </table>,
      );
    });

    await flushMicrotasks();

    expect(
      document.querySelector('[data-testid="editor-input"]'),
    ).not.toBeNull();

    act(() => {
      root.unmount();
    });
  });

  it("keeps the writable display content shrinkable so clipped cells can show an ellipsis", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <table>
          <tbody>
            <tr>
              <WriteableCell
                cellComponent={
                  <span>Very long organization settings value</span>
                }
                inputComponent={<div data-testid="editor-input">editor</div>}
                isEditorOpen={false}
                linkComponent={<button type="button">Open relation</button>}
              />
            </tr>
          </tbody>
        </table>,
      );
    });

    const contentRow = container.querySelector(
      "[data-studio-cell-content] > div",
    );
    if (!(contentRow instanceof HTMLDivElement)) {
      throw new Error("Could not find writable content row");
    }

    const textWrapper = contentRow.firstElementChild;
    if (!(textWrapper instanceof HTMLDivElement)) {
      throw new Error("Could not find writable text wrapper");
    }

    expect(contentRow.className).toContain("min-w-0");
    expect(textWrapper.className).toContain("min-w-0");
    expect(textWrapper.className).toContain("flex-1");
    expect(textWrapper.className).toContain("truncate");

    act(() => {
      root.unmount();
    });
  });
});
