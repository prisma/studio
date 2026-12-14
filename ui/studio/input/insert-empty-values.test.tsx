import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column } from "@/data/adapter";

import { BooleanInput } from "./BooleanInput";
import { DateInput } from "./DateInput";
import { EnumInput } from "./EnumInput";
import { JsonInput } from "./JsonInput";
import { NumericInput } from "./NumericInput";
import { RawInput } from "./RawInput";
import { TimeInput } from "./TimeInput";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * PRS-1370: in the insert row an empty cell means "leave it to the database".
 * Editors must not start from, or submit, a value Studio invented (`""`, `0`,
 * `Date(0)`, `false`, `{}`), and an explicit NULL or empty string must stay a
 * deliberate action.
 */

function createColumn(args: {
  defaultValue?: string | null;
  format?: string;
  group: Column["datatype"]["group"];
  isArray?: boolean;
  nullable: boolean;
  typeName: string;
}): Column {
  const { defaultValue = null, format, group, isArray = false } = args;

  return {
    datatype: {
      format,
      group,
      isArray,
      isNative: true,
      name: args.typeName,
      options: [],
      schema: "pg_catalog",
    },
    defaultValue,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: !args.nullable && defaultValue == null,
    name: "value",
    nullable: args.nullable,
    pkPosition: null,
    schema: "public",
    table: "things",
  } as Column;
}

const mountedRoots: Root[] = [];

function render(element: ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mountedRoots.push(root);

  act(() => {
    root.render(element);
  });

  return {
    button(text: string) {
      return [...container.querySelectorAll("button")].find(
        (button) =>
          (button.getAttribute("aria-label") ?? button.textContent) === text,
      );
    },
    container,
    input() {
      const input = container.querySelector("input, textarea");

      if (!input) {
        throw new Error("Expected an input element");
      }

      return input as HTMLInputElement | HTMLTextAreaElement;
    },
  };
}

function inputText(
  element: HTMLInputElement | HTMLTextAreaElement,
  text: string,
) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;

  act(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      element,
      text,
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressEnter(element: HTMLElement) {
  act(() => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
      }),
    );
  });
}

afterEach(() => {
  act(() => {
    for (const root of mountedRoots.splice(0)) {
      root.unmount();
    }
  });
  document.body.innerHTML = "";
});

const requiredText = createColumn({
  group: "string",
  nullable: false,
  typeName: "text",
});
const nullableTextWithDefault = createColumn({
  defaultValue: "'note'::text",
  group: "string",
  nullable: true,
  typeName: "text",
});
const nullableText = createColumn({
  group: "string",
  nullable: true,
  typeName: "text",
});
const requiredInt = createColumn({
  group: "numeric",
  nullable: false,
  typeName: "int4",
});

describe("insert-row editors (PRS-1370)", () => {
  describe("RawInput", () => {
    it("goes back to untouched, not to an empty string, when a required text cell is cleared", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <RawInput
          column={requiredText}
          context="insert"
          onSubmit={onSubmit}
          readonly={false}
          showSaveAction={false}
          value="Ada"
        />,
      );

      inputText(harness.input(), "");
      pressEnter(harness.input());

      expect(onSubmit).toHaveBeenCalledWith(undefined);
    });

    it("stores an explicit empty string from its own action", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <RawInput
          column={requiredText}
          context="insert"
          onSubmit={onSubmit}
          readonly={false}
          showSaveAction={false}
          value={undefined}
        />,
      );

      act(() => {
        harness.button("Set to empty string")!.click();
      });

      expect(onSubmit).toHaveBeenCalledWith("");
    });

    it("stores an explicit NULL where the column would otherwise get its default", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <RawInput
          column={nullableTextWithDefault}
          context="insert"
          onSubmit={onSubmit}
          readonly={false}
          showSaveAction={false}
          value={undefined}
        />,
      );

      act(() => {
        harness.button("Set to NULL")!.click();
      });

      expect(onSubmit).toHaveBeenCalledWith(null);
    });

    it("does not offer NULL where an empty cell already ends up NULL", () => {
      const harness = render(
        <RawInput
          column={nullableText}
          context="insert"
          onSubmit={vi.fn()}
          readonly={false}
          showSaveAction={false}
          value={undefined}
        />,
      );

      expect(harness.button("Set to NULL")).toBeUndefined();
      expect(harness.button("Set to empty string")).toBeDefined();
    });

    it("keeps editing existing rows unchanged: clearing a nullable cell sets NULL", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <RawInput
          column={nullableText}
          context="edit"
          onSubmit={onSubmit}
          readonly={false}
          value="Ada"
        />,
      );

      expect(harness.button("Set to empty string")).toBeUndefined();

      inputText(harness.input(), "");
      pressEnter(harness.input());

      expect(onSubmit).toHaveBeenCalledWith(null);
    });
  });

  describe("NumericInput", () => {
    it("starts a required number cell empty instead of 0", () => {
      const harness = render(
        <NumericInput
          column={requiredInt}
          context="insert"
          onSubmit={vi.fn()}
          readonly={false}
          showSaveAction={false}
          value={undefined}
        />,
      );

      expect(harness.input().value).toBe("");
    });

    it("goes back to untouched, not to 0, when a required number cell is cleared", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <NumericInput
          column={requiredInt}
          context="insert"
          onSubmit={onSubmit}
          readonly={false}
          showSaveAction={false}
          value={5}
        />,
      );

      inputText(harness.input(), "");
      pressEnter(harness.input());

      expect(onSubmit).toHaveBeenCalledWith(undefined);
    });

    it("keeps editing existing rows unchanged: clearing a required number sets 0", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <NumericInput
          column={requiredInt}
          context="edit"
          onSubmit={onSubmit}
          readonly={false}
          value={5}
        />,
      );

      inputText(harness.input(), "");
      pressEnter(harness.input());

      expect(onSubmit).toHaveBeenCalledWith(0);
    });
  });

  describe("clearing an explicit value returns the cell to untouched", () => {
    it("RawInput: an explicit empty string, typed over and erased, submits undefined", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <RawInput
          column={nullableTextWithDefault}
          context="insert"
          onSubmit={onSubmit}
          readonly={false}
          showSaveAction={false}
          value=""
        />,
      );

      inputText(harness.input(), "a");
      inputText(harness.input(), "");
      pressEnter(harness.input());

      expect(onSubmit).toHaveBeenCalledWith(undefined);
    });

    it("RawInput: an explicit NULL, typed over and erased, submits undefined", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <RawInput
          column={nullableTextWithDefault}
          context="insert"
          onSubmit={onSubmit}
          readonly={false}
          showSaveAction={false}
          value={null}
        />,
      );

      inputText(harness.input(), "a");
      inputText(harness.input(), "");
      pressEnter(harness.input());

      expect(onSubmit).toHaveBeenCalledWith(undefined);
    });

    it("RawInput: confirming an explicit empty string without editing keeps it", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <RawInput
          column={nullableTextWithDefault}
          context="insert"
          onSubmit={onSubmit}
          readonly={false}
          showSaveAction={false}
          value=""
        />,
      );

      pressEnter(harness.input());

      expect(onSubmit).not.toHaveBeenCalled();
    });

    it("NumericInput: an explicit NULL, typed over and erased, submits undefined", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <NumericInput
          column={createColumn({
            defaultValue: "7",
            group: "numeric",
            nullable: true,
            typeName: "int4",
          })}
          context="insert"
          onSubmit={onSubmit}
          readonly={false}
          showSaveAction={false}
          value={null}
        />,
      );

      inputText(harness.input(), "1");
      inputText(harness.input(), "");
      pressEnter(harness.input());

      expect(onSubmit).toHaveBeenCalledWith(undefined);
    });

    it.each([
      {
        editor: "JsonInput",
        column: createColumn({
          defaultValue: "'{}'::jsonb",
          group: "json",
          nullable: true,
          typeName: "jsonb",
        }),
        Component: JsonInput,
        typed: "{}",
      },
      {
        editor: "TimeInput",
        column: createColumn({
          defaultValue: "'12:00:00'::time",
          format: "HH:mm:ss",
          group: "time",
          nullable: true,
          typeName: "time",
        }),
        Component: TimeInput,
        typed: "10:00:00",
      },
      {
        editor: "DateInput",
        column: createColumn({
          defaultValue: "CURRENT_DATE",
          format: "YYYY-MM-DD",
          group: "datetime",
          nullable: true,
          typeName: "date",
        }),
        Component: DateInput,
        typed: "2026-12-14",
      },
    ])(
      "$editor: an explicit NULL, typed over and erased, submits undefined; unedited it stays",
      ({ column, Component, typed }) => {
        const onSubmit = vi.fn();
        const edited = render(
          <Component
            column={column}
            context="insert"
            onSubmit={onSubmit}
            readonly={false}
            showSaveAction={false}
            value={null}
          />,
        );

        inputText(edited.input(), typed);
        inputText(edited.input(), "");
        pressEnter(edited.input());

        expect(onSubmit).toHaveBeenCalledWith(undefined);

        const keep = vi.fn();
        const unedited = render(
          <Component
            column={column}
            context="insert"
            onSubmit={keep}
            readonly={false}
            showSaveAction={false}
            value={null}
          />,
        );

        pressEnter(unedited.input());

        expect(keep).not.toHaveBeenCalled();
      },
    );

    it("BooleanInput: a required boolean can cycle back to untouched in the insert row, not when editing", () => {
      const requiredBoolean = createColumn({
        group: "boolean",
        nullable: false,
        typeName: "bool",
      });
      const onSubmit = vi.fn();
      const harness = render(
        <BooleanInput
          column={requiredBoolean}
          context="insert"
          onSubmit={onSubmit}
          readonly={false}
          showSaveAction={false}
          value={true}
        />,
      );
      const checkbox =
        harness.container.querySelector<HTMLElement>('[role="checkbox"]')!;

      act(() => {
        checkbox.click();
      });

      expect(harness.container.textContent).toContain("(required)");

      pressEnter(checkbox);

      expect(onSubmit).toHaveBeenCalledWith(undefined);

      const editSubmit = vi.fn();
      const edit = render(
        <BooleanInput
          column={requiredBoolean}
          context="edit"
          onSubmit={editSubmit}
          readonly={false}
          value={true}
        />,
      );
      const editCheckbox =
        edit.container.querySelector<HTMLElement>('[role="checkbox"]')!;

      act(() => {
        editCheckbox.click();
      });
      pressEnter(editCheckbox);

      expect(editSubmit).toHaveBeenCalledWith(false);
    });

    it("BooleanInput: an explicit NULL cycled back to empty submits undefined", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <BooleanInput
          column={createColumn({
            defaultValue: "true",
            group: "boolean",
            nullable: true,
            typeName: "bool",
          })}
          context="insert"
          onSubmit={onSubmit}
          readonly={false}
          showSaveAction={false}
          value={null}
        />,
      );
      const checkbox =
        harness.container.querySelector<HTMLElement>('[role="checkbox"]')!;

      // empty -> false -> true -> empty
      for (let click = 0; click < 3; click++) {
        act(() => {
          checkbox.click();
        });
      }

      expect(harness.container.textContent).toContain("(default value)");

      pressEnter(checkbox);

      expect(onSubmit).toHaveBeenCalledWith(undefined);
    });

    it("NumericInput: confirming an explicit NULL without editing keeps it", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <NumericInput
          column={createColumn({
            defaultValue: "7",
            group: "numeric",
            nullable: true,
            typeName: "int4",
          })}
          context="insert"
          onSubmit={onSubmit}
          readonly={false}
          showSaveAction={false}
          value={null}
        />,
      );

      pressEnter(harness.input());

      expect(onSubmit).not.toHaveBeenCalled();
    });
  });

  it("DateInput selects no day in an untouched required date cell", () => {
    render(
      <DateInput
        column={createColumn({
          format: "YYYY-MM-DD",
          group: "datetime",
          nullable: false,
          typeName: "date",
        })}
        context="insert"
        onSubmit={vi.fn()}
        readonly={false}
        showSaveAction={false}
        value={undefined}
      />,
    );

    expect(
      document.querySelectorAll(
        '[aria-selected="true"], [data-selected="true"]',
      ).length,
    ).toBe(0);
  });

  it("TimeInput submits midnight typed into an untouched required time cell", () => {
    const onSubmit = vi.fn();
    const harness = render(
      <TimeInput
        column={createColumn({
          format: "HH:mm:ss",
          group: "time",
          nullable: false,
          typeName: "time",
        })}
        context="insert"
        onSubmit={onSubmit}
        readonly={false}
        showSaveAction={false}
        value={undefined}
      />,
    );

    inputText(harness.input(), "00:00:00");
    pressEnter(harness.input());

    expect(onSubmit).toHaveBeenCalledWith("00:00:00");
  });

  it("DateInput starts a required timestamp cell empty instead of 1970", () => {
    const harness = render(
      <DateInput
        column={createColumn({
          format: "YYYY-MM-DD HH:mm:ss.SSS",
          group: "datetime",
          nullable: false,
          typeName: "timestamp",
        })}
        context="insert"
        onSubmit={vi.fn()}
        readonly={false}
        showSaveAction={false}
        value={undefined}
      />,
    );

    expect(harness.input().value).toBe("");
  });

  it("JsonInput starts a required JSON cell empty instead of {}", () => {
    const harness = render(
      <JsonInput
        column={createColumn({
          group: "json",
          nullable: false,
          typeName: "jsonb",
        })}
        context="insert"
        onSubmit={vi.fn()}
        readonly={false}
        showSaveAction={false}
        value={undefined}
      />,
    );

    expect(harness.input().value).toBe("");
  });

  it("BooleanInput starts a required boolean cell untouched instead of false", () => {
    const harness = render(
      <BooleanInput
        column={createColumn({
          group: "boolean",
          nullable: false,
          typeName: "bool",
        })}
        context="insert"
        onSubmit={vi.fn()}
        readonly={false}
        showSaveAction={false}
        value={undefined}
      />,
    );

    expect(harness.container.textContent).toContain("(required)");
    expect(harness.container.textContent).not.toContain("false");
  });

  describe("labels and actions match what will be saved (review)", () => {
    const enumColumn = (args: {
      defaultValue?: string | null;
      nullable: boolean;
    }): Column => {
      const column = createColumn({
        defaultValue: args.defaultValue,
        group: "enum",
        nullable: args.nullable,
        typeName: "user_role",
      });

      return {
        ...column,
        datatype: { ...column.datatype, options: ["User", "Admin"] },
      };
    };

    it("EnumInput lets a required enum with no default go back to untouched in the insert row", () => {
      const onSubmit = vi.fn();
      const harness = render(
        <EnumInput
          column={enumColumn({ nullable: false })}
          context="insert"
          onSubmit={onSubmit}
          options={["User", "Admin"]}
          readonly={false}
          showSaveAction={false}
          value="Admin"
        />,
      );
      const untouched = [...harness.container.querySelectorAll("button")].find(
        (button) => button.textContent === "(required)",
      );

      expect(untouched).toBeDefined();

      act(() => {
        untouched!.click();
      });
      pressEnter(untouched!);

      expect(onSubmit).toHaveBeenCalledWith(undefined);
    });

    it("EnumInput calls an untouched required enum with no default required, not default", () => {
      const harness = render(
        <EnumInput
          column={enumColumn({ nullable: false })}
          context="insert"
          onSubmit={vi.fn()}
          options={["User", "Admin"]}
          readonly={false}
          showSaveAction={false}
          value={undefined}
        />,
      );

      expect(harness.container.textContent).toContain("(required)");
      expect(harness.container.textContent).not.toContain("(default value)");
    });

    it("EnumInput calls an untouched nullable enum with no default NULL, not default", () => {
      const harness = render(
        <EnumInput
          column={enumColumn({ nullable: true })}
          context="insert"
          onSubmit={vi.fn()}
          options={["User", "Admin"]}
          readonly={false}
          showSaveAction={false}
          value={undefined}
        />,
      );

      expect(harness.container.textContent).not.toContain("(default value)");
    });

    it("BooleanInput shows an explicit NULL as NULL and doesn't offer NULL again", () => {
      const harness = render(
        <BooleanInput
          column={createColumn({
            defaultValue: "true",
            group: "boolean",
            nullable: true,
            typeName: "bool",
          })}
          context="insert"
          onSubmit={vi.fn()}
          readonly={false}
          showSaveAction={false}
          value={null}
        />,
      );

      expect(harness.container.textContent).toContain("NULL");
      expect(harness.container.textContent).not.toContain("(default value)");
      expect(harness.button("Set to NULL")).toBeUndefined();
    });

    it("RawInput doesn't offer an empty string on a column that can't hold one (uuid)", () => {
      const harness = render(
        <RawInput
          column={createColumn({
            group: "raw",
            nullable: false,
            typeName: "uuid",
          })}
          context="insert"
          onSubmit={vi.fn()}
          readonly={false}
          showSaveAction={false}
          value={undefined}
        />,
      );

      expect(harness.button("Set to empty string")).toBeUndefined();
    });
  });
});
