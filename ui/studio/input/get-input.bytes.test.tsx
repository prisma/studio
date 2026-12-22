import type { Cell } from "@tanstack/react-table";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column, DataType } from "@/data/adapter";

import { getInput } from "./get-input";

/**
 * PRS-1463: the grid shows a binary value as `\x…` hex, but the editor showed
 * the Buffer JSON (`{"type":"Buffer","data":[0,1]}`), and saving an edit of it
 * wrote that JSON's text into the column as bytes.
 */

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createColumn(
  datatype: Partial<DataType> & Pick<DataType, "group" | "name">,
  overrides: Partial<Column> = {},
): Column {
  return {
    datatype: {
      isArray: false,
      isNative: true,
      options: [],
      schema: "public",
      ...datatype,
    },
    defaultValue: null,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: false,
    name: "payload",
    nullable: true,
    pkPosition: null,
    schema: "public",
    table: "files",
    ...overrides,
  } as Column;
}

const byteaColumn = createColumn({ group: "string", name: "bytea" });
const mysqlBlobColumn = createColumn({ group: "string", name: "blob" });
const sqliteBlobColumn = createColumn({
  affinity: "BLOB",
  group: "raw",
  name: "BLOB",
});
const sqliteUntypedColumn = createColumn({
  affinity: "BLOB",
  group: "raw",
  name: "",
});
const postgresBitColumn = createColumn({ group: "raw", name: "bit" });

const mounted: Array<() => void> = [];

afterEach(() => {
  for (const unmount of mounted.splice(0)) {
    unmount();
  }

  document.body.innerHTML = "";
});

function renderEditor(args: {
  column?: Column;
  context?: "edit" | "insert";
  value: unknown;
}) {
  const onSubmit = vi.fn();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const cell = {
    getValue: () => args.value,
  } as unknown as Cell<Record<string, unknown>, unknown>;

  act(() => {
    root.render(
      getInput({
        cell,
        column: args.column ?? byteaColumn,
        context: args.context ?? "edit",
        onSubmit,
        readonly: false,
      }),
    );
  });

  mounted.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const field = container.querySelector("input, textarea");

  if (
    !(field instanceof HTMLInputElement) &&
    !(field instanceof HTMLTextAreaElement)
  ) {
    throw new Error("Expected an input or textarea");
  }

  return {
    alert: () => container.querySelector('[role="alert"]')?.textContent ?? null,
    field,
    onSubmit,
    pressEnter: () => pressKey(field, "Enter"),
    type: (text: string) => typeValue(field, text),
  };
}

function typeValue(
  field: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;

  act(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      field,
      value,
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressKey(field: HTMLElement, key: string) {
  act(() => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key }),
    );
  });
}

const bufferJson = (data: number[]) => ({ data, type: "Buffer" });

describe("editing a binary cell", () => {
  it("shows the same \\x hex the grid shows, not Buffer JSON", () => {
    const editor = renderEditor({ value: bufferJson([0, 1]) });

    expect(editor.field.value).toBe("\\x0001");
  });

  it("shows every byte of a long value, not the grid's shortened form", () => {
    const data = Array.from({ length: 100 }, (_, index) => index);
    const editor = renderEditor({ value: bufferJson(data) });

    expect(editor.field.value).toBe(
      `\\x${data.map((byte) => byte.toString(16).padStart(2, "0")).join("")}`,
    );
  });

  it.each([
    { column: mysqlBlobColumn, label: "MySQL blob", value: bufferJson([255]) },
    // node:sqlite returns a Uint8Array, which reaches the grid as this JSON.
    { column: sqliteBlobColumn, label: "SQLite BLOB", value: { 0: 255 } },
  ])("shows a $label value as hex", ({ column, value }) => {
    const editor = renderEditor({ column, value });

    expect(editor.field.value).toBe("\\xff");
  });

  it("stages nothing when the value is saved unchanged", () => {
    const editor = renderEditor({ value: bufferJson([0, 1]) });

    editor.pressEnter();

    expect(editor.onSubmit).not.toHaveBeenCalled();
  });

  it("stages exactly the bytes of edited hex", () => {
    const editor = renderEditor({ value: bufferJson([0, 1]) });

    editor.type("\\x00015cFF");
    editor.pressEnter();

    expect(editor.onSubmit).toHaveBeenCalledExactlyOnceWith(
      bufferJson([0x00, 0x01, 0x5c, 0xff]),
    );
  });

  it("stages no bytes for \\x alone", () => {
    const editor = renderEditor({ value: bufferJson([0, 1]) });

    editor.type("\\x");
    editor.pressEnter();

    expect(editor.onSubmit).toHaveBeenCalledExactlyOnceWith(bufferJson([]));
  });

  it.each([
    ['{"type":"Buffer","data":[0,1]} '],
    ["0001"],
    ["\\x001"],
    ["\\x00zz"],
    ["\\x00 01"],
    ["hello"],
  ])("rejects %j and stages nothing", (draft) => {
    const editor = renderEditor({ value: bufferJson([0, 1]) });

    editor.type(draft);
    editor.pressEnter();

    expect(editor.onSubmit).not.toHaveBeenCalled();
    expect(editor.alert()).toBe(
      "Enter bytes as \\x followed by two hex digits per byte, like \\x48656c6c6f.",
    );
    expect(editor.field.value).toBe(draft);

    editor.type(`${draft}0`);
    expect(editor.alert()).toBeNull();
  });

  it("stages NULL for a cleared value in a nullable column", () => {
    const editor = renderEditor({ value: bufferJson([0, 1]) });

    editor.type("");
    editor.pressEnter();

    expect(editor.onSubmit).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("rejects a cleared value in a NOT NULL column", () => {
    const editor = renderEditor({
      column: createColumn(
        { group: "string", name: "bytea" },
        { isRequired: true, nullable: false },
      ),
      value: bufferJson([0, 1]),
    });

    editor.type("");
    editor.pressEnter();

    expect(editor.onSubmit).not.toHaveBeenCalled();
    expect(editor.alert()).toBe(
      "This column can't be NULL. Enter \\x for no bytes.",
    );
  });

  it("reads hex typed into a NULL bytea cell as bytes", () => {
    const editor = renderEditor({ value: null });

    expect(editor.field.value).toBe("");

    editor.type("\\x0102");
    editor.pressEnter();

    expect(editor.onSubmit).toHaveBeenCalledExactlyOnceWith(bufferJson([1, 2]));
  });

  it("reads hex typed into the insert row as bytes", () => {
    const editor = renderEditor({ context: "insert", value: undefined });

    editor.type("\\xab");
    editor.pressEnter();

    expect(editor.onSubmit).toHaveBeenCalledExactlyOnceWith(bufferJson([171]));
  });

  it("keeps the text editor for text stored in a SQLite column declared without a type", () => {
    const editor = renderEditor({
      column: sqliteUntypedColumn,
      value: "hello",
    });

    expect(editor.field.value).toBe("hello");

    editor.type("hello!");
    editor.pressEnter();

    expect(editor.onSubmit).toHaveBeenCalledExactlyOnceWith("hello!");
  });

  it("keeps the text editor for an empty SQLite column declared without a type", () => {
    const editor = renderEditor({ column: sqliteUntypedColumn, value: null });

    editor.type("note");
    editor.pressEnter();

    expect(editor.onSubmit).toHaveBeenCalledExactlyOnceWith("note");
  });

  it("edits a SQLite column declared without a type that holds bytes as hex", () => {
    const editor = renderEditor({
      column: sqliteUntypedColumn,
      value: { 0: 1 },
    });

    expect(editor.field.value).toBe("\\x01");
  });

  it("keeps the text editor for PostgreSQL bit strings", () => {
    const editor = renderEditor({ column: postgresBitColumn, value: "0101" });

    expect(editor.field.value).toBe("0101");

    editor.type("0110");
    editor.pressEnter();

    expect(editor.onSubmit).toHaveBeenCalledExactlyOnceWith("0110");
  });

  it("keeps the JSON editor for a Buffer-shaped value in a JSON column", () => {
    const editor = renderEditor({
      column: createColumn({ group: "json", name: "jsonb" }),
      value: bufferJson([0, 1]),
    });

    expect(editor.field.value).not.toContain("\\x");
  });
});
