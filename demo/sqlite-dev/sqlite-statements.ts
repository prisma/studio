/**
 * Counts the SQL statements in `sql` the way SQLite tokenizes them.
 *
 * This follows SQLite's own `sqlite3_complete()` (src/complete.c): block
 * comments do not nest, `'…'`, `"…"`, `` `…` `` and `[…]` are quoted, `$` is an
 * identifier character (there is no dollar-quoting), and the semicolons inside
 * a `CREATE TRIGGER … BEGIN … END` body do not end the statement. Bind
 * parameters (`$a(b;c)`) are read as single tokens, as SQLite's tokenizer
 * does. Empty
 * statements (`;;`) and comments are not counted.
 */
export function countSqliteStatements(sql: string): number {
  let state = State.Start;
  let count = 0;
  let index = 0;

  while (index < sql.length) {
    const [token, next] = readToken(sql, index);
    const previous = state;

    state = TRANSITIONS[state]![token]!;
    index = next;

    if (
      token === Token.Semi &&
      state === State.Start &&
      previous > State.Start
    ) {
      count += 1;
    }
  }

  return state > State.Start ? count + 1 : count;
}

const enum Token {
  Semi = 0,
  Whitespace = 1,
  Other = 2,
  Explain = 3,
  Create = 4,
  Temp = 5,
  Trigger = 6,
  End = 7,
}

const enum State {
  Invalid = 0,
  Start = 1,
  Normal = 2,
  Explain = 3,
  Create = 4,
  Trigger = 5,
  Semi = 6,
  End = 7,
}

// Rows are states, columns are tokens, as in sqlite3_complete().
// prettier-ignore
const TRANSITIONS: readonly (readonly State[])[] = [
  /*            Semi  WS  Other Explain Create Temp Trigger End */
  /* Invalid */ [1,   0,  2,    3,      4,     2,   2,      2],
  /* Start   */ [1,   1,  2,    3,      4,     2,   2,      2],
  /* Normal  */ [1,   2,  2,    2,      2,     2,   2,      2],
  /* Explain */ [1,   3,  3,    2,      4,     2,   2,      2],
  /* Create  */ [1,   4,  2,    2,      2,     4,   5,      2],
  /* Trigger */ [6,   5,  5,    5,      5,     5,   5,      5],
  /* Semi    */ [6,   6,  5,    5,      5,     5,   5,      7],
  /* End     */ [1,   7,  5,    5,      5,     5,   5,      5],
];

// Maps, not object literals: a word like `constructor` must not find an
// Object.prototype member.
const KEYWORDS = new Map<string, Token>([
  ["create", Token.Create],
  ["end", Token.End],
  ["explain", Token.Explain],
  ["temp", Token.Temp],
  ["temporary", Token.Temp],
  ["trigger", Token.Trigger],
]);

const CLOSING_QUOTE = new Map<string, string>([
  ['"', '"'],
  ["'", "'"],
  ["[", "]"],
  ["`", "`"],
]);

/** Reads the token at `start`; returns it and the index just past it. */
function readToken(sql: string, start: number): [Token, number] {
  const char = sql[start]!;

  if (char === ";") {
    return [Token.Semi, start + 1];
  }

  if (isSqliteSpace(char)) {
    return [Token.Whitespace, start + 1];
  }

  if (char === "-" && sql[start + 1] === "-") {
    const end = sql.indexOf("\n", start);

    return [Token.Whitespace, end === -1 ? sql.length : end + 1];
  }

  if (char === "/" && sql[start + 1] === "*") {
    const end = sql.indexOf("*/", start + 2);

    return [Token.Whitespace, end === -1 ? sql.length : end + 2];
  }

  const closing = CLOSING_QUOTE.get(char);

  if (closing) {
    // A doubled closing quote ('it''s') reads as two adjacent quoted tokens,
    // which is the same as one for counting statements.
    const end = sql.indexOf(closing, start + 1);

    return [Token.Other, end === -1 ? sql.length : end + 1];
  }

  if (char === "$" || char === "@" || char === ":" || char === "#") {
    const end = readParameter(sql, start);

    if (end > start + 1) {
      return [Token.Other, end];
    }
  }

  if (isIdentifierChar(char)) {
    let end = start + 1;

    while (end < sql.length && isIdentifierChar(sql[end]!)) {
      end += 1;
    }

    const keyword = KEYWORDS.get(sql.slice(start, end).toLowerCase());

    return [keyword ?? Token.Other, end];
  }

  return [Token.Other, start + 1];
}

/**
 * Reads a named bind parameter (`$name`, `:name`, `@name`, `#name`) the way
 * SQLite's tokenizer does, including `::` and a TCL-style `(...)` suffix, so
 * a `;` or quote inside `$a(...)` doesn't split or hide a statement. Returns
 * `start + 1` when nothing follows the sigil.
 */
function readParameter(sql: string, start: number): number {
  let index = start + 1;
  let nameLength = 0;

  while (index < sql.length) {
    const char = sql[index]!;

    if (isIdentifierChar(char)) {
      nameLength += 1;
      index += 1;
    } else if (char === "(" && nameLength > 0) {
      index += 1;

      while (
        index < sql.length &&
        sql[index] !== ")" &&
        !isSqliteSpace(sql[index]!)
      ) {
        index += 1;
      }

      return sql[index] === ")" ? index + 1 : index;
    } else if (char === ":" && sql[index + 1] === ":") {
      index += 2;
    } else {
      break;
    }
  }

  // A nameless parameter (`::::`) is an error to SQLite either way; consume
  // what was scanned so it isn't rescanned from every following colon.
  return index;
}

/**
 * SQLite's whitespace: ASCII space, tab, newline, vertical tab, form feed and
 * carriage return. Other Unicode spaces (such as a non-breaking space) are
 * identifier characters to SQLite.
 */
function isSqliteSpace(char: string): boolean {
  return (
    char === " " ||
    char === "\t" ||
    char === "\n" ||
    char === "\v" ||
    char === "\f" ||
    char === "\r"
  );
}

/** SQLite's IdChar(): letters, digits, `_`, `$` and any non-ASCII character. */
function isIdentifierChar(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char) || char.charCodeAt(0) > 0x7f;
}

const TRANSACTION_CONTROL_KEYWORDS = new Set([
  "begin",
  "commit",
  "end",
  "release",
  "rollback",
  "savepoint",
]);

/**
 * Whether `sql` starts with a statement that controls a transaction, after
 * any whitespace, comments and empty statements (SQLite skips those, so
 * `;commit` still commits). Inside a transaction batch such a statement would
 * end or split the transaction the demo opened, so the batch's rollback
 * couldn't undo it.
 *
 * A single forward scan: each comment ends at its first `*\/`, so hostile
 * input can't make it backtrack.
 */
export function isTransactionControl(sql: string): boolean {
  let index = 0;

  while (index < sql.length) {
    const char = sql[index]!;

    if (char === ";" || isSqliteSpace(char)) {
      index += 1;
    } else if (char === "-" && sql[index + 1] === "-") {
      const end = sql.indexOf("\n", index);

      if (end === -1) {
        return false;
      }

      index = end + 1;
    } else if (char === "/" && sql[index + 1] === "*") {
      const end = sql.indexOf("*/", index + 2);

      if (end === -1) {
        return false;
      }

      index = end + 2;
    } else {
      break;
    }
  }

  let end = index;

  while (end < sql.length && isIdentifierChar(sql[end]!)) {
    end += 1;
  }

  return TRANSACTION_CONTROL_KEYWORDS.has(sql.slice(index, end).toLowerCase());
}
