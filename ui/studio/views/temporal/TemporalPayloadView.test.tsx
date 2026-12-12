import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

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

    act(() => {
      root.render(
        <TemporalPayloadView
          entityLinksByPath={
            new Map([
              [
                "a.b.c.orderId",
                { href: "#view=table&table=orders", label: "orders.id" },
              ],
            ])
          }
          forceOpenPaths={new Set(["a", "a.b", "a.b.c"])}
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

    act(() => root.unmount());
  });
});
