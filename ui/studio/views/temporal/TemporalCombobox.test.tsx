import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  filterComboboxOptions,
  TemporalCombobox,
  type TemporalComboboxOption,
} from "./TemporalCombobox";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const options = [
  { detail: "407 runs", value: "orderFulfillment" },
  { detail: "166 runs", value: "subscriptionBilling" },
  { value: "merchantPayout" },
];

function Harness(props: {
  initial: string;
  onFormSubmit?: () => void;
  options?: TemporalComboboxOption[];
}) {
  const [value, setValue] = useState(props.initial);
  const combobox = (
    <TemporalCombobox
      id="type"
      listLabel="Workflow Types"
      onChange={setValue}
      options={props.options ?? options}
      value={value}
    />
  );

  if (!props.onFormSubmit) {
    return combobox;
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        props.onFormSubmit?.();
      }}
    >
      {combobox}
      <button type="submit">Save</button>
    </form>
  );
}

describe("TemporalCombobox", () => {
  let root: Root | undefined;

  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = "";
  });

  function render(initial = "") {
    const container = document.createElement("div");

    document.body.append(container);
    root = createRoot(container);
    act(() => root!.render(<Harness initial={initial} />));

    return container.querySelector("input")!;
  }

  function type(input: HTMLInputElement, text: string) {
    act(() => {
      input.focus();
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  const press = (input: HTMLInputElement, key: string) =>
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key }),
      );
    });
  const listed = () =>
    [...document.querySelectorAll('[role="option"]')].map(
      (item) => item.textContent,
    );

  it("lists the options that match the typed text, and Enter takes the first", () => {
    const input = render();

    type(input, "bill");
    expect(listed()).toEqual(["subscriptionBilling166 runs"]);

    press(input, "Enter");
    expect(input.value).toBe("subscriptionBilling");
    expect(listed()).toEqual([]);
  });

  it("opens the whole list from the button, with the current value marked", () => {
    const input = render("merchantPayout");

    act(() =>
      document
        .querySelector<HTMLElement>('[aria-label="Show all Workflow Types"]')!
        .click(),
    );

    // Every option, not only those that match the value in the field.
    expect(listed()).toHaveLength(3);
    expect(
      document.querySelector('[role="option"][aria-selected="true"]')!
        .textContent,
    ).toBe("merchantPayout");

    press(input, "ArrowUp");
    press(input, "Enter");
    expect(input.value).toBe("subscriptionBilling");
  });

  it("does not take the first option when the typed text is cleared", () => {
    const input = render();

    type(input, "bill");
    type(input, "");
    press(input, "Enter");
    expect(input.value).toBe("");
  });

  it("keeps a value that is not in the list", () => {
    const input = render();

    type(input, "newWorkflow");
    expect(listed()).toEqual([]);

    press(input, "Enter");
    expect(input.value).toBe("newWorkflow");
  });

  it("does not submit an enclosing form on Enter when options shrink past the highlighted index", () => {
    const onFormSubmit = vi.fn();
    const container = document.createElement("div");

    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root!.render(
        <Harness
          initial="merchantPayout"
          onFormSubmit={onFormSubmit}
          options={options}
        />,
      ),
    );

    const input = container.querySelector("input")!;

    act(() =>
      document
        .querySelector<HTMLElement>('[aria-label="Show all Workflow Types"]')!
        .click(),
    );

    // Highlight sits on index 2 ("merchantPayout"). Shrink the list to 2 items.
    act(() =>
      root!.render(
        <Harness
          initial="merchantPayout"
          onFormSubmit={onFormSubmit}
          options={options.slice(0, 2)}
        />,
      ),
    );

    let enterEvent!: KeyboardEvent;
    act(() => {
      enterEvent = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
      });
      input.dispatchEvent(enterEvent);
    });

    expect(enterEvent.defaultPrevented).toBe(true);
    expect(onFormSubmit).not.toHaveBeenCalled();
    expect(input.value).toBe("merchantPayout");
    expect(listed()).toEqual([]);

    // Reopening and arrowing starts cleanly at the first available option.
    press(input, "ArrowDown");
    press(input, "ArrowDown");
    press(input, "Enter");
    expect(input.value).toBe("orderFulfillment");
  });
});

describe("filterComboboxOptions", () => {
  it("puts exact matches before other prefix matches and contains matches", () => {
    expect(
      filterComboboxOptions(
        [{ value: "subscriptionBilling" }, { value: "billing" }],
        "bill",
      ).map((option) => option.value),
    ).toEqual(["billing", "subscriptionBilling"]);

    expect(
      filterComboboxOptions(
        [{ value: "orders-dlq" }, { value: "orders" }],
        "orders",
      ).map((option) => option.value),
    ).toEqual(["orders", "orders-dlq"]);
  });
});
