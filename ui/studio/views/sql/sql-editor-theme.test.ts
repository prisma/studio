import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";

import { sqlEditorTheme } from "./sql-editor-theme";

/** The CSS that CodeMirror mounts for an editor with Studio's SQL theme. */
function mountedEditorCss(): string {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ extensions: sqlEditorTheme }),
  });
  const css = [...document.querySelectorAll("style")]
    .map((style) => style.textContent)
    .join("\n");
  view.destroy();
  return css;
}

/** Studio's own rules for a completion icon class, with their `content`. */
function completionIconContents(css: string, iconClass: string): string[] {
  const pattern = new RegExp(
    `\\.\\S+ \\.${iconClass}:after \\{content: ([^;]+);`,
    "g",
  );
  return [...css.matchAll(pattern)].map(([, content]) => content!);
}

describe("sql editor theme", () => {
  it("does not draw SQL keyword completions with the primary-key icon", () => {
    // CodeMirror's stock theme gives keyword completions a key glyph, which
    // Studio uses for primary and foreign keys everywhere else.
    const css = mountedEditorCss();

    expect(completionIconContents(css, "cm-completionIcon-keyword")).toEqual([
      "'𝑘'",
    ]);
  });

  it("leaves the table, column and other completion icons to CodeMirror", () => {
    const css = mountedEditorCss();

    // Tables and schemas complete as "type", columns as "property".
    for (const iconClass of [
      "cm-completionIcon-type",
      "cm-completionIcon-property",
      "cm-completionIcon-variable",
      "cm-completionIcon-constant",
    ]) {
      expect(completionIconContents(css, iconClass)).toEqual([]);
    }
  });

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
