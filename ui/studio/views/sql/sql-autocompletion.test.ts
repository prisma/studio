import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";

import {
  renderSqlCompletionIcon,
  renderSqlCompletionKindLabel,
  SQL_COMPLETION_ICONS,
  SQL_COMPLETION_KIND_LABELS,
  sqlAutocompletion,
} from "./sql-autocompletion";
import type { SqlCompletionKind } from "./sql-editor-config";

const KINDS = Object.keys(SQL_COMPLETION_ICONS) as SqlCompletionKind[];

let view: EditorView | undefined;

afterEach(() => {
  view?.destroy();
  view = undefined;
});

describe("sql autocompletion icons", () => {
  it.each(KINDS)("draws the %s icon as an inline SVG element", (kind) => {
    const icon = renderSqlCompletionIcon({ label: "x", type: kind });
    const svg = icon.querySelector("svg");

    expect(icon.dataset.completionKind).toBe(kind);
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(svg?.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(svg?.children.length).toBeGreaterThan(0);
  });

  it("gives every kind its own icon", () => {
    const drawings = KINDS.map(
      (kind) =>
        renderSqlCompletionIcon({ label: "x", type: kind }).querySelector("svg")
          ?.innerHTML,
    );

    expect(new Set(drawings).size).toBe(KINDS.length);
  });

  it("draws a table and a SQL type differently", () => {
    const table = renderSqlCompletionIcon({
      label: "incidents",
      type: "table",
    });
    const sqlType = renderSqlCompletionIcon({
      label: "decimal",
      type: "sql-type",
    });

    expect(table.querySelector("svg")?.innerHTML).not.toBe(
      sqlType.querySelector("svg")?.innerHTML,
    );
  });

  it("names each kind in words after the label", () => {
    expect(
      Object.fromEntries(
        KINDS.map((kind) => [
          kind,
          renderSqlCompletionKindLabel({ label: "x", type: kind })
            ?.textContent ?? null,
        ]),
      ),
    ).toEqual({
      alias: "Alias",
      builtin: "Command",
      column: "Column",
      keyword: "Keyword",
      other: null,
      schema: "Schema",
      "sql-type": "SQL type",
      table: "Table",
    });
    expect(SQL_COMPLETION_KIND_LABELS.other).toBe("");
  });

  it("uses no CSS images, which a host page's CSP may block", () => {
    view = new EditorView({
      parent: document.body,
      state: EditorState.create({ extensions: sqlAutocompletion() }),
    });
    const autocompleteRules = [...document.querySelectorAll("style")]
      .flatMap((style) => (style.textContent ?? "").split("\n"))
      .filter((rule) => /completion|autocomplete/i.test(rule));

    expect(autocompleteRules.join("\n")).toContain(".cm-studioCompletionIcon");
    expect(
      autocompleteRules.filter((rule) => /url\(|data:/.test(rule)),
    ).toEqual([]);
  });
});
