import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { joinPayloadPath } from "@/data/temporal";

import { payloadSizeText, TemporalPayloadView } from "./TemporalPayloadView";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mountedRoots: Root[] = [];

function render(value: unknown) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mountedRoots.push(root);

  act(() => {
    root.render(<TemporalPayloadView value={value} />);
  });

  return container;
}

describe("TemporalPayloadView", () => {
  afterEach(() => {
    while (mountedRoots.length > 0) {
      const root = mountedRoots.pop()!;
      act(() => {
        root.unmount();
      });
    }
    document.body.innerHTML = "";
  });

  it("lists each field with its name and value, strings without quotes", () => {
    const container = render({ amount: 540, paid: false, stage: "settled" });
    const names = [...container.querySelectorAll("dt")].map(
      (dt) => dt.textContent,
    );
    const values = [...container.querySelectorAll("dd")].map(
      (dd) => dd.textContent,
    );

    expect(names).toEqual(["amount", "paid", "stage"]);
    expect(values).toEqual(["540", "false", "settled"]);
  });

  it("opens nested objects two levels deep and folds deeper ones", () => {
    const container = render({ a: { b: { c: { d: 1 } } } });
    const toggles = [...container.querySelectorAll("button")];

    expect(
      toggles.map((button) => button.getAttribute("aria-expanded")),
    ).toEqual(["true", "true", "false"]);
    expect(container.textContent).not.toContain("d1");

    act(() => {
      toggles[2]!.click();
    });

    expect(container.textContent).toContain("d1");
  });

  it("says when a value is null, an empty string, or an empty object", () => {
    const container = render({ empty: "", none: null, nothing: {} });

    expect(container.textContent).toContain("emptyempty");
    expect(container.textContent).toContain("nonenull");
    expect(container.textContent).toContain("nothingNo fields");
  });

  it("lets a long ID wrap after its separators, not mid-word", () => {
    const container = render({ id: "inv_demo_vwait_2992660" });

    expect(container.querySelectorAll("wbr")).toHaveLength(3);
    expect(container.querySelector("dd")!.textContent).toBe(
      "inv_demo_vwait_2992660",
    );
  });

  it("shows a value that is not an object on its own", () => {
    expect(render("done").textContent).toBe("done");
  });

  it("counts fields and items", () => {
    expect(payloadSizeText({ a: 1 })).toBe("1 field");
    expect(payloadSizeText([1, 2])).toBe("2 items");
  });

  it("auto-unfolds forced paths, highlights matching text, and renders database entity chips", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mountedRoots.push(root);

    const pathA = joinPayloadPath("", "a");
    const pathAB = joinPayloadPath(pathA, "b");
    const pathABC = joinPayloadPath(pathAB, "c");
    const pathOrderId = joinPayloadPath(pathABC, "orderId");

    act(() => {
      root.render(
        <TemporalPayloadView
          entityLinksByPath={
            new Map([
              [
                pathOrderId,
                { href: "#view=table&table=orders", label: "orders.id" },
              ],
            ])
          }
          forceOpenPaths={new Set([pathA, pathAB, pathABC])}
          highlightQuery="ord_99"
          value={{ a: { b: { c: { orderId: "ord_9912" } } } }}
        />,
      );
    });

    expect(container.querySelector("mark")?.textContent).toBe("ord_99");
    const chip = container.querySelector<HTMLAnchorElement>(
      'a[href="#view=table&table=orders"]',
    );
    expect(chip).not.toBeNull();
    expect(chip!.textContent).toContain("orders.id");
  });

  it("maps case-insensitive highlights back to original offsets when lowercasing changes length", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mountedRoots.push(root);

    act(() => {
      root.render(<TemporalPayloadView highlightQuery="x" value="İx" />);
    });

    expect(container.querySelector("mark")?.textContent).toBe("x");
    expect(container.textContent).toBe("İx");

    act(() => {
      root.render(<TemporalPayloadView highlightQuery="İ" value="İx" />);
    });

    expect(container.querySelector("mark")?.textContent).toBe("İ");
    expect(container.textContent).toBe("İx");
  });

  it("keeps literal JSON keys with dots distinct from nested paths", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mountedRoots.push(root);

    const nestedOrderPath = joinPayloadPath(
      joinPayloadPath("", "a"),
      "orderId",
    );

    act(() => {
      root.render(
        <TemporalPayloadView
          entityLinksByPath={
            new Map([
              [
                nestedOrderPath,
                {
                  href: "#view=table&table=orders&id=ord_99",
                  label: "orders.id",
                },
              ],
            ])
          }
          value={{ a: { orderId: "ord_99" }, "a.orderId": "other" }}
        />,
      );
    });

    const chips = container.querySelectorAll(
      '[data-testid="temporal-entity-chip"]',
    );
    expect(chips).toHaveLength(1);
    expect(chips[0]!.parentElement?.textContent).toContain("ord_99");
    expect(chips[0]!.parentElement?.textContent).not.toContain("other");
  });

  it("reopens a collapsed forced branch when the search changes while preserving manual collapse during the same search", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mountedRoots.push(root);

    const pathA = joinPayloadPath("", "a");
    const pathAB = joinPayloadPath(pathA, "b");
    const pathABC = joinPayloadPath(pathAB, "c");
    const payload = { a: { b: { c: { first: "alpha", second: "beta" } } } };

    act(() => {
      root.render(
        <TemporalPayloadView
          forceOpenPaths={new Set([pathA, pathAB, pathABC])}
          highlightQuery="alpha"
          value={payload}
        />,
      );
    });

    expect(container.textContent).toContain("alpha");

    // Collapse branch `c` during the current search.
    const cToggle = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.startsWith("c"),
    )!;
    act(() => {
      cToggle.click();
    });
    expect(cToggle.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain("alpha");

    // Re-rendering with the same search query (e.g. live poll) keeps it collapsed.
    act(() => {
      root.render(
        <TemporalPayloadView
          forceOpenPaths={new Set([pathA, pathAB, pathABC])}
          highlightQuery="alpha"
          value={payload}
        />,
      );
    });
    expect(cToggle.getAttribute("aria-expanded")).toBe("false");

    // Searching for another leaf under the same branch reopens it.
    act(() => {
      root.render(
        <TemporalPayloadView
          forceOpenPaths={new Set([pathA, pathAB, pathABC])}
          highlightQuery="beta"
          value={payload}
        />,
      );
    });
    expect(cToggle.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("beta");
  });

  it("reopens only the navigated target's collapsed ancestors on an explicit reveal signal and keeps manual collapse stable on polls", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mountedRoots.push(root);

    const pathA = joinPayloadPath("", "a");
    const pathAB = joinPayloadPath(pathA, "b");
    const pathABC = joinPayloadPath(pathAB, "c");
    const pathABD = joinPayloadPath(pathAB, "d");
    const payload = {
      a: {
        b: {
          c: { first: "needle-one" },
          d: { second: "needle-two" },
        },
      },
    };
    const allForced = new Set([pathA, pathAB, pathABC, pathABD]);

    act(() => {
      root.render(
        <TemporalPayloadView
          forceOpenPaths={allForced}
          highlightQuery="needle"
          value={payload}
        />,
      );
    });

    // Manually collapse both branches c and d.
    const findToggle = (prefix: string) =>
      [...container.querySelectorAll("button")].find((btn) =>
        btn.textContent?.startsWith(prefix),
      )!;
    act(() => {
      findToggle("c").click();
      findToggle("d").click();
    });
    expect(findToggle("c").getAttribute("aria-expanded")).toBe("false");
    expect(findToggle("d").getAttribute("aria-expanded")).toBe("false");

    // Explicit reveal targeting branch d reopens d while leaving c collapsed.
    const revealD = { nonce: 1, paths: new Set([pathA, pathAB, pathABD]) };
    act(() => {
      root.render(
        <TemporalPayloadView
          forceOpenPaths={new Set(allForced)}
          highlightQuery="needle"
          revealRequest={revealD}
          value={payload}
        />,
      );
    });
    expect(findToggle("c").getAttribute("aria-expanded")).toBe("false");
    expect(findToggle("d").getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("needle-two");

    // Collapse d again; an ordinary poll (same query & same revealRequest) keeps d collapsed.
    act(() => {
      findToggle("d").click();
    });
    expect(findToggle("d").getAttribute("aria-expanded")).toBe("false");

    act(() => {
      root.render(
        <TemporalPayloadView
          forceOpenPaths={new Set(allForced)}
          highlightQuery="needle"
          revealRequest={revealD}
          value={payload}
        />,
      );
    });
    expect(findToggle("d").getAttribute("aria-expanded")).toBe("false");

    // Another explicit navigation bumps nonce and reopens d (even when top ancestor a was collapsed).
    act(() => {
      findToggle("a").click();
    });
    expect(findToggle("a").getAttribute("aria-expanded")).toBe("false");
    act(() => {
      root.render(
        <TemporalPayloadView
          forceOpenPaths={new Set(allForced)}
          highlightQuery="needle"
          revealRequest={{ nonce: 2, paths: new Set([pathA, pathAB, pathABD]) }}
          value={payload}
        />,
      );
    });
    expect(findToggle("a").getAttribute("aria-expanded")).toBe("true");
    expect(findToggle("d").getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("needle-two");
  });
});
