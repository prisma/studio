import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useIsTruncated } from "./use-is-truncated";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/** Widths the stubbed layout reports for the measured element. */
const layout = { clientWidth: 100, scrollWidth: 100 };
const observers: Array<{
  callback: ResizeObserverCallback;
  disconnected: boolean;
  observed: Element[];
}> = [];

beforeEach(() => {
  layout.clientWidth = 100;
  layout.scrollWidth = 100;
  observers.length = 0;

  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => layout.clientWidth,
  );
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
    () => layout.scrollWidth,
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly entry: (typeof observers)[number];

      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, disconnected: false, observed: [] };
        observers.push(this.entry);
      }

      observe(element: Element) {
        this.entry.observed.push(element);
      }

      disconnect() {
        this.entry.disconnected = true;
      }

      unobserve() {}
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function Probe(props: { text: string }) {
  const [ref, isTruncated] = useIsTruncated<HTMLSpanElement>(props.text);

  return (
    <span ref={ref} data-truncated={String(isTruncated)}>
      {props.text}
    </span>
  );
}

function renderProbe(text: string) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(<Probe text={text} />);
  });

  const read = () =>
    container.querySelector("span")?.getAttribute("data-truncated");

  return {
    read,
    rerender(next: string) {
      act(() => {
        root.render(<Probe text={next} />);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
    },
  };
}

describe("useIsTruncated", () => {
  it("is false when the text fits", () => {
    const probe = renderProbe("int4");

    expect(probe.read()).toBe("false");
    probe.unmount();
  });

  it("is true when the text is wider than the element", () => {
    layout.scrollWidth = 140;
    const probe = renderProbe("datemultirange");

    expect(probe.read()).toBe("true");
    probe.unmount();
  });

  it("updates when the element is resized", () => {
    const probe = renderProbe("datemultirange");

    expect(probe.read()).toBe("false");
    expect(observers[0]?.observed).toHaveLength(1);

    layout.clientWidth = 40;
    act(() => {
      observers[0]?.callback([], {} as ResizeObserver);
    });
    expect(probe.read()).toBe("true");

    layout.clientWidth = 200;
    act(() => {
      observers[0]?.callback([], {} as ResizeObserver);
    });
    expect(probe.read()).toBe("false");
    probe.unmount();
  });

  it("measures again when the text changes without a resize", () => {
    const probe = renderProbe("int4");

    expect(probe.read()).toBe("false");

    layout.scrollWidth = 300;
    probe.rerender("tstzmultirange");
    expect(probe.read()).toBe("true");
    probe.unmount();
  });

  it("stops observing on unmount", () => {
    const probe = renderProbe("int4");

    probe.unmount();
    expect(observers.every((observer) => observer.disconnected)).toBe(true);
  });
});
