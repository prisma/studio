import { autocompletion, type Completion } from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import {
  Code,
  Columns3,
  createElement,
  Dot,
  type IconNode,
  Layers2,
  Shapes,
  SquareTerminal,
  Table,
  Tag,
} from "lucide";

import {
  getSqlCompletionKind,
  type SqlCompletionKind,
} from "./sql-editor-config";

/**
 * The lucide icon for each kind of SQL suggestion. Where Prisma Console's icon
 * set (`@pdp/ui/icons`) has a glyph for the kind, this uses the same one.
 */
export const SQL_COMPLETION_ICONS: Record<SqlCompletionKind, IconNode> = {
  alias: Tag,
  builtin: SquareTerminal,
  column: Columns3,
  keyword: Code,
  other: Dot,
  schema: Layers2,
  "sql-type": Shapes,
  table: Table,
};

/** The word shown on the right of a suggestion, naming its kind. */
export const SQL_COMPLETION_KIND_LABELS: Record<SqlCompletionKind, string> = {
  alias: "Alias",
  builtin: "Command",
  column: "Column",
  keyword: "Keyword",
  other: "",
  schema: "Schema",
  "sql-type": "SQL type",
  table: "Table",
};

/** Names the suggestion's kind in words, after its label and detail. */
export function renderSqlCompletionKindLabel(
  completion: Completion,
): HTMLElement | null {
  const kind = getSqlCompletionKind(completion);
  const text = SQL_COMPLETION_KIND_LABELS[kind];

  if (!text) {
    return null;
  }

  const label = document.createElement("span");
  label.className = "cm-studioCompletionKind";
  label.dataset.completionKind = kind;
  label.textContent = text;

  return label;
}

/** Draws a suggestion's icon as an inline SVG element (no CSS images). */
export function renderSqlCompletionIcon(completion: Completion): HTMLElement {
  const kind = getSqlCompletionKind(completion);
  const icon = document.createElement("span");
  icon.className = "cm-studioCompletionIcon";
  icon.dataset.completionKind = kind;
  icon.setAttribute("aria-hidden", "true");
  icon.appendChild(
    createElement(SQL_COMPLETION_ICONS[kind], {
      "aria-hidden": "true",
      height: 14,
      "stroke-width": 2,
      width: 14,
    }),
  );

  return icon;
}

const sqlAutocompletionTheme = EditorView.theme({
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": {
    alignItems: "center",
    display: "flex",
  },
  ".cm-tooltip-autocomplete .cm-completionLabel": {
    flexGrow: "1",
    minWidth: "0",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  // A column's type can be far longer than its name (SQLite accepts any
  // declared type), so it gives way first, with an ellipsis, and never takes
  // more than half the row from the name.
  ".cm-tooltip-autocomplete .cm-completionDetail": {
    color: "var(--foreground)",
    flexShrink: "1",
    fontSize: "12px",
    fontStyle: "normal",
    marginLeft: "0",
    maxWidth: "50%",
    minWidth: "0",
    opacity: "0.75",
    overflow: "hidden",
    paddingLeft: "24px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  ".cm-studioCompletionKind": {
    color: "var(--muted-foreground)",
    flexShrink: "0",
    fontFamily: "var(--font-family-sans)",
    fontSize: "11px",
    minWidth: "5.5em",
    paddingLeft: "12px",
    textAlign: "right",
  },
  ".cm-studioCompletionIcon": {
    alignItems: "center",
    color: "var(--muted-foreground)",
    display: "inline-flex",
    flexShrink: "0",
    height: "14px",
    justifyContent: "center",
    marginRight: "8px",
    verticalAlign: "-2px",
    width: "14px",
  },
});

/**
 * Autocomplete for the SQL editor. Each suggestion shows a lucide icon for its
 * kind in place of CodeMirror's letter glyphs, then its label, then a column's
 * type, then its kind in words.
 */
export function sqlAutocompletion() {
  return [
    autocompletion({
      addToOptions: [
        { position: 20, render: renderSqlCompletionIcon },
        { position: 90, render: renderSqlCompletionKindLabel },
      ],
      icons: false,
    }),
    sqlAutocompletionTheme,
  ];
}
