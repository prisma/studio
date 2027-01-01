import { describe, expect, it } from "vitest";

import {
  buildClipboardText,
  buildPasteChanges,
  getRangeCellCount,
  normalizeSelectionRange,
  parseClipboardMatrix,
} from "./cell-selection";

describe("cell-selection", () => {
  it("counts only the cells a range still covers after rows or columns shrink", () => {
    const range = { columnEnd: 1, columnStart: 0, rowEnd: 2, rowStart: 0 };

    expect(getRangeCellCount({ columnCount: 2, range, rowCount: 3 })).toBe(6);
    // The selection outlived a refresh that left two rows: four cells are copied.
    expect(getRangeCellCount({ columnCount: 2, range, rowCount: 2 })).toBe(4);
    expect(getRangeCellCount({ columnCount: 1, range, rowCount: 3 })).toBe(3);
    expect(getRangeCellCount({ columnCount: 2, range, rowCount: 0 })).toBe(0);
  });

  it("normalizes reversed ranges", () => {
    const range = normalizeSelectionRange({
      start: { columnId: "name", columnIndex: 2, rowIndex: 4 },
      end: { columnId: "id", columnIndex: 0, rowIndex: 1 },
    });

    expect(range).toEqual({
      rowStart: 1,
      rowEnd: 4,
      columnStart: 0,
      columnEnd: 2,
    });
  });

  it("builds clipboard text for selected range", () => {
    const text = buildClipboardText({
      range: {
        rowStart: 0,
        rowEnd: 1,
        columnStart: 0,
        columnEnd: 1,
      },
      rows: [
        { id: 1, name: "Ada", status: "active" },
        { id: 2, name: "Lin", status: "disabled" },
      ],
      columnIds: ["id", "name", "status"],
    });

    expect(text).toBe("1\tAda\n2\tLin");
  });

  it("copies bytes columns as full, untruncated hex", () => {
    const bytea = {
      datatype: { isArray: false, isNative: true, name: "bytea" },
    };
    const jsonb = {
      datatype: { isArray: false, isNative: true, name: "jsonb" },
    };
    const lookalike = { type: "Buffer", data: [72, 105] };
    const text = buildClipboardText({
      range: { rowStart: 0, rowEnd: 0, columnStart: 0, columnEnd: 2 },
      rows: [
        {
          id: 1,
          payload: {
            type: "Buffer",
            data: Array.from({ length: 100 }, () => 0xab),
          },
          settings: lookalike,
        },
      ],
      columnIds: ["id", "payload", "settings"],
      columns: { payload: bytea, settings: jsonb },
    });

    expect(text).toBe(
      `1\t\\x${"ab".repeat(100)}\t${JSON.stringify(lookalike)}`,
    );
  });

  it("ignores inherited properties when looking up column datatypes", () => {
    const text = buildClipboardText({
      range: { rowStart: 0, rowEnd: 0, columnStart: 0, columnEnd: 1 },
      rows: [{ constructor: "x" }],
      columnIds: ["constructor"],
      columns: {},
    });

    expect(text).toBe("x");
  });

  it("parses clipboard matrix", () => {
    expect(parseClipboardMatrix("a\tb\n1\t2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("maps paste matrix onto target range", () => {
    const changes = buildPasteChanges({
      range: {
        rowStart: 1,
        rowEnd: 2,
        columnStart: 0,
        columnEnd: 1,
      },
      matrix: [
        ["a", "b"],
        ["c", "d"],
      ],
      rowCount: 4,
      columnIds: ["id", "name", "status"],
    });

    expect(changes).toEqual([
      { rowIndex: 1, columnId: "id", value: "a" },
      { rowIndex: 1, columnId: "name", value: "b" },
      { rowIndex: 2, columnId: "id", value: "c" },
      { rowIndex: 2, columnId: "name", value: "d" },
    ]);
  });

  it("fills entire selection with a single pasted value", () => {
    const changes = buildPasteChanges({
      range: {
        rowStart: 1,
        rowEnd: 2,
        columnStart: 0,
        columnEnd: 1,
      },
      matrix: [["x"]],
      rowCount: 4,
      columnIds: ["id", "name", "status"],
      canWrite: ({ columnId }) => columnId !== "id",
    });

    expect(changes).toEqual([
      { rowIndex: 1, columnId: "name", value: "x" },
      { rowIndex: 2, columnId: "name", value: "x" },
    ]);
  });

  describe("line breaks, tabs and quotes in values", () => {
    const copyRow = (row: Record<string, unknown>) =>
      buildClipboardText({
        columnIds: Object.keys(row),
        range: {
          columnEnd: Object.keys(row).length - 1,
          columnStart: 0,
          rowEnd: 0,
          rowStart: 0,
        },
        rows: [row],
      });

    it("reads a quoted multi-line cell from a spreadsheet as one value", () => {
      expect(parseClipboardMatrix('"Line one\nLine two"')).toEqual([
        ["Line one\nLine two"],
      ]);
    });

    it("reads tabs and doubled quotes inside quoted fields", () => {
      expect(
        parseClipboardMatrix('"a\tb"\t"He said ""hi""\nbye"\nc\td\n'),
      ).toEqual([
        ["a\tb", 'He said "hi"\nbye'],
        ["c", "d"],
      ]);
    });

    it("reads quoted line breaks in rows that end with \\r\\n", () => {
      expect(parseClipboardMatrix('"x\ny"\tz\r\nw\tv\r\n')).toEqual([
        ["x\ny", "z"],
        ["w", "v"],
      ]);
    });

    it("keeps text that only contains or starts with quotes as it is", () => {
      for (const text of [
        'He said "hi"',
        '{"a":1}',
        '"hello"',
        '"hello" world',
        '""',
        '"',
        '"a"b\tc',
      ]) {
        expect(parseClipboardMatrix(text)).toEqual([text.split("\t")]);
      }
    });

    it("doesn't let a quote that never closes swallow later cells or rows", () => {
      expect(parseClipboardMatrix('"abc\tdef\nghi\tjkl')).toEqual([
        ['"abc', "def"],
        ["ghi", "jkl"],
      ]);
      expect(parseClipboardMatrix('"abc\n"def\nghi')).toEqual([
        ['"abc'],
        ['"def'],
        ["ghi"],
      ]);
    });

    it("splits rows, line endings and empty cells without quotes as before", () => {
      expect(parseClipboardMatrix("")).toEqual([]);
      expect(parseClipboardMatrix("\r")).toEqual([]);
      expect(parseClipboardMatrix("\n")).toEqual([[""]]);
      expect(parseClipboardMatrix("a\r\nb\r\n")).toEqual([["a"], ["b"]]);
      expect(parseClipboardMatrix("a\n\n")).toEqual([["a"], [""]]);
      expect(parseClipboardMatrix("a\n\r")).toEqual([["a"]]);
      expect(parseClipboardMatrix('"x\ny"\n\r\r')).toEqual([["x\ny"]]);
      expect(parseClipboardMatrix("a\t\t\n\tb")).toEqual([
        ["a", "", ""],
        ["", "b"],
      ]);
      expect(parseClipboardMatrix("a\rb\tc")).toEqual([["ab", "c"]]);
    });

    it("copies a value with a line break or tab as a quoted field", () => {
      expect(
        copyRow({
          id: 1,
          note: "Line 1\nLine 2\tTabbed\n\nAfter blank",
          quoted: 'He said "hi"\r\nbye',
        }),
      ).toBe(
        '1\t"Line 1\nLine 2\tTabbed\n\nAfter blank"\t"He said ""hi""\r\nbye"',
      );
    });

    it("copies JSON and other text with quotes without adding any", () => {
      expect(
        copyRow({
          json: { a: 1 },
          jsonText: '{"a":"b"}',
          string: '"hello"',
          text: 'He said "hi"',
        }),
      ).toBe('{"a":1}\t{"a":"b"}\t"hello"\tHe said "hi"');
      expect(copyRow({ json: '"hello"' })).toBe('"hello"');
    });

    it("quotes a value that would otherwise be read back as a quoted field", () => {
      expect(copyRow({ text: '"say ""hi"""' })).toBe('"""say """"hi"""""""');
    });

    it("round-trips tricky values through copy and paste exactly", () => {
      const values = [
        "Line one\nLine two",
        "trailing line break\n",
        "\nleading line break",
        "windows\r\nline\r\nbreaks",
        "lone\rreturn",
        "tab\there",
        "\t",
        "\n",
        '"',
        '""',
        '"hello"',
        '"say ""hi"""',
        '"quoted\nstart',
        'ends with quote"',
        '{"a":"line\\nbreak"}',
        'He said "hi"\nbye',
        "",
        "plain",
      ];

      // One copied cell, pasted back. A single empty cell is empty clipboard
      // text, which pastes nothing, as before (PRS-1561).
      for (const value of values.filter((value) => value !== "")) {
        expect(parseClipboardMatrix(copyRow({ value }))).toEqual([[value]]);
      }

      // A range with every value, pasted back.
      const rows = values.map((value, index) => ({
        index: String(index),
        value,
      }));
      const text = buildClipboardText({
        columnIds: ["index", "value"],
        range: {
          columnEnd: 1,
          columnStart: 0,
          rowEnd: rows.length - 1,
          rowStart: 0,
        },
        rows,
      });

      expect(parseClipboardMatrix(text)).toEqual(
        rows.map((row) => [row.index, row.value]),
      );
    });

    it("copies a value whose opening quote never closes so it can't swallow later cells", () => {
      const copyGrid = (grid: string[][]) =>
        buildClipboardText({
          columnIds: grid[0]!.map((_, index) => String(index)),
          range: {
            columnEnd: grid[0]!.length - 1,
            columnStart: 0,
            rowEnd: grid.length - 1,
            rowStart: 0,
          },
          rows: grid.map((cells) =>
            Object.fromEntries(
              cells.map((cell, index) => [String(index), cell]),
            ),
          ),
        });

      for (const grid of [
        [['"hello', 'world"']],
        [['"Best', 'Seller"', "z"]],
        [['"', 'x"']],
        [['"', '"']],
        [['"a""', 'b"', "c"]],
        [['"hello'], ["a"], ["b"], ['12"']],
      ]) {
        expect(parseClipboardMatrix(copyGrid(grid))).toEqual(grid);
      }

      expect(copyGrid([['"hello']])).toBe('"""hello"');
    });

    it("round-trips random grids of quotes, tabs and line breaks exactly", () => {
      // A fixed seed keeps the grids the same on every run.
      let seed = 42;
      const random = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
      };
      const pick = <T>(items: T[]) =>
        items[Math.floor(random() * items.length)]!;
      const characters = ["a", "b", '"', '"', "\t", "\n", "\r"];

      for (let attempt = 0; attempt < 5000; attempt++) {
        const rowCount = 1 + Math.floor(random() * 3);
        const columnCount = 1 + Math.floor(random() * 3);
        const rows = Array.from({ length: rowCount }, () =>
          Object.fromEntries(
            Array.from({ length: columnCount }, (_, column) => [
              String(column),
              Array.from({ length: Math.floor(random() * 5) }, () =>
                pick(characters),
              ).join(""),
            ]),
          ),
        );
        const grid = rows.map((row) => Object.values(row));

        // In one column, an empty last cell is a trailing line break, which
        // adds no row, and one empty cell is empty text, as before (PRS-1561).
        if (columnCount === 1 && grid.at(-1)![0] === "") {
          continue;
        }

        const text = buildClipboardText({
          columnIds: Object.keys(rows[0]!),
          range: {
            columnEnd: columnCount - 1,
            columnStart: 0,
            rowEnd: rowCount - 1,
            rowStart: 0,
          },
          rows,
        });

        // The copied grid is in both, so a failure shows which grid broke.
        expect({ grid, pasted: parseClipboardMatrix(text) }).toEqual({
          grid,
          pasted: grid,
        });
      }
    });

    it("reads a quoted cell pasted into a range as one value for every cell", () => {
      const changes = buildPasteChanges({
        columnIds: ["id", "description"],
        matrix: parseClipboardMatrix('"Line one\nLine two"'),
        range: { columnEnd: 1, columnStart: 1, rowEnd: 1, rowStart: 0 },
        rowCount: 2,
      });

      expect(changes).toEqual([
        { columnId: "description", rowIndex: 0, value: "Line one\nLine two" },
        { columnId: "description", rowIndex: 1, value: "Line one\nLine two" },
      ]);
    });
  });
});
