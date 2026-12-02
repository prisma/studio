import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";

import { sqlEditorTheme } from "./sql-editor-theme";

describe("sql editor theme", () => {
  it("keeps the active line see-through so selected text shows its highlight", () => {
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ extensions: sqlEditorTheme }),
    });
    const editorCss = [...document.querySelectorAll("style")]
      .map((style) => style.textContent)
      .join("\n");
    view.destroy();

    // CodeMirror paints the selection behind the lines, so an opaque active
    // line would hide it.
    expect(editorCss).toMatch(
      /\.cm-activeLine \{background-color: var\(--code-active-line\);/,
    );

    const indexCss = readFileSync(
      resolve(process.cwd(), "ui/index.css"),
      "utf8",
    );
    const tokenValues = [
      ...indexCss.matchAll(/--code-active-line:\s*([^;]+);/g),
    ].map(([, value]) => value);

    expect(tokenValues).toHaveLength(2);
    for (const value of tokenValues) {
      expect(value).toMatch(/^color-mix\(.+, transparent\)$/);
    }
  });
});
