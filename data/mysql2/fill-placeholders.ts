/**
 * Fills the placeholders of a MySQL statement, in order, with
 * `formatValue(placeholder, parameter)`. As in mysql2, `?` stands for a value
 * and `??` for a name; three or more `?` in a row are left as written.
 *
 * A placeholder only counts in SQL text. A `?` inside a quoted name, a string
 * or a comment belongs to that token and is left as written. Quoted names,
 * strings and comments are recognised as MySQL reads them by default, and
 * every block comment is skipped, as mysql2 does. Placeholders beyond the last parameter
 * are left unfilled, and a statement without parameters is returned
 * unchanged.
 */
export function fillPlaceholders(
  sql: string,
  parameters: readonly unknown[],
  formatValue: (placeholder: "?" | "??", value: unknown) => string,
): string {
  if (parameters.length === 0) {
    return sql;
  }

  let result = "";
  let chunkStart = 0;
  let index = 0;
  let parameterIndex = 0;

  while (index < sql.length && parameterIndex < parameters.length) {
    if (sql[index] === "?") {
      let end = index + 1;

      while (sql[end] === "?") {
        end += 1;
      }

      if (end - index <= 2) {
        result += sql.slice(chunkStart, index);
        result += formatValue(
          end - index === 1 ? "?" : "??",
          parameters[parameterIndex],
        );
        parameterIndex += 1;
        chunkStart = end;
      }

      index = end;
      continue;
    }

    index = skipToken(sql, index);
  }

  return result + sql.slice(chunkStart);
}

/**
 * Returns the index just past the token that starts at `index`: a quoted
 * name, a string, a comment, or a single character of anything else.
 */
function skipToken(sql: string, index: number): number {
  const char = sql[index];
  const nextChar = sql[index + 1];

  if (char === "`") {
    return skipQuoted(sql, index, "`", { backslashEscapes: false });
  }

  if (char === "'" || char === '"') {
    return skipQuoted(sql, index, char, { backslashEscapes: true });
  }

  // MySQL only starts a `--` comment when whitespace or a control character
  // follows, so `2--1` stays an expression.
  if (
    char === "#" ||
    (char === "-" && nextChar === "-" && isCommentSpace(sql[index + 2]))
  ) {
    const lineEnd = sql.indexOf("\n", index);

    return lineEnd === -1 ? sql.length : lineEnd + 1;
  }

  if (char === "/" && nextChar === "*") {
    const commentEnd = sql.indexOf("*/", index + 2);

    return commentEnd === -1 ? sql.length : commentEnd + 2;
  }

  return index + 1;
}

function skipQuoted(
  sql: string,
  start: number,
  quote: string,
  options: { backslashEscapes: boolean },
): number {
  let index = start + 1;

  while (index < sql.length) {
    const char = sql[index];

    if (options.backslashEscapes && char === "\\") {
      index += 2;
      continue;
    }

    if (char === quote) {
      // A doubled quote stands for one quote character inside the token.
      if (sql[index + 1] === quote) {
        index += 2;
        continue;
      }

      return index + 1;
    }

    index += 1;
  }

  return sql.length;
}

function isCommentSpace(char: string | undefined): boolean {
  if (char === undefined) {
    return true;
  }

  const code = char.charCodeAt(0);

  return code <= 0x20 || code === 0x7f;
}
