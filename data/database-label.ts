/**
 * Turns whatever an embedder knows about its connection into a label that is
 * safe to show: in the UI, in the DOM and in the browser tab title.
 *
 * Embedders should call this on the server, before the label leaves it, and
 * Studio applies it again to the `databaseLabel` prop. Running it twice gives
 * the same result.
 *
 * - Labels longer than 2,000 characters are dropped without being scanned.
 * - Look-alike characters become their plain form (full-width letters), and
 *   invisible format characters (zero-width spaces, soft hyphens, direction
 *   overrides) are removed before anything else, so they cannot hide a secret
 *   or make text read backwards. Control characters become spaces.
 * - A connection URL becomes `host:port/database` (or the file name for SQLite
 *   and other host-less URLs). User names, passwords, query parameters such
 *   as `api_key`, and fragments are dropped.
 * - A URL is only shown when it reads unambiguously: `new URL` parses it and
 *   no `@` follows its credentials. Otherwise a malformed password could be
 *   mistaken for a host or path, so the URL and everything after it are
 *   dropped instead of guessed at. Studio then falls back to the name the
 *   database reports.
 * - A key=value connection string (ADO.NET `Host=db;Password=…` or libpq
 *   `host=db password=…`) becomes `host:port/database` built from its host,
 *   port and database fields only. Every other field is dropped, and when it
 *   names no host or database the label is dropped entirely.
 * - Other plain text is kept up to the first secret, in any case: a key
 *   followed by `=` or `:` that holds a secret or a user name, or a
 *   `Bearer <token>`. A key holds a secret when one of its whole parts
 *   (split on `_`, `-`, `.`) is `pass`, `passwd`, `password`, `pw`, `pwd`,
 *   `secret(s)`, `token`, `auth`, `key`, `credential(s)`, `apikey` or
 *   `accesskey` (so `access_key`, `x-api-key`, `private_key`), or when it
 *   contains `password`, `passwd`, `secret`, `token`, `credential`, `apikey`,
 *   `accesskey`, `privatekey` or `authorization` anywhere (`sslpassword`,
 *   `client_secret`). Short words only match a whole part, so `Turkey:`,
 *   `Bypass:` and `OAuth:` are kept. User-name keys are `user`, `username`,
 *   `user id`, `uid` and `login`. That key and everything after it are
 *   dropped, since its value may hold spaces or quotes and cannot be bounded
 *   safely. Words that hold credentials
 *   (`user:password@…`) and query strings (`?key=value`) are dropped too.
 * - Text is also cut at a secret that needs no key: a JWT (the format of
 *   Prisma API keys) or a token with a known prefix (`sk_live_`, `sk_test_`,
 *   `ghp_`, `github_pat_`, `xoxb-`, an `AKIA…` AWS key ID).
 *
 * When the connection's fields are available, prefer building the label from
 * them (e.g. `${host}:${port}/${database}`).
 *
 * @returns the safe label, or `null` when nothing displayable is left.
 */
export function formatDatabaseLabel(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string" || value.length > MAX_LABEL_LENGTH) {
    return null;
  }

  const normalized = normalizeLabelText(value);

  if (normalized.length > MAX_LABEL_LENGTH) {
    return null;
  }

  const connection = formatConnectionString(normalized);
  const text =
    connection === undefined ? formatText(normalized) : (connection ?? "");
  const label = text.replace(/\s+/g, " ").trim();

  return label.length > 0 ? label : null;
}

/**
 * Longer labels are dropped rather than scanned: real ones are a few hundred
 * characters at most, and the cleaning below slows down quadratically on
 * long hostile input (100,000 characters took about 7 seconds).
 */
const MAX_LABEL_LENGTH = 2000;

/**
 * Makes text safe to check and show. Look-alike characters become their plain
 * form (full-width `ｐａｓｓｗｏｒｄ＝` becomes `password=`). Invisible format
 * characters such as zero-width spaces, soft hyphens and direction overrides
 * are removed, so they can neither hide a secret from the checks nor make
 * text read backwards. Control characters become spaces.
 *
 * Also used for the name the database reports, which is shown as is.
 */
export function normalizeLabelText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\p{Cc}/gu, " ");
}

/**
 * Secrets that need no key: JWTs (the format of Prisma API keys) and the
 * documented prefixes of common API tokens. Each needs enough characters to
 * be a real token, so `sk_live dashboard` or `AKIA replica` are kept.
 */
const TOKEN_PATTERNS = [
  /\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]*/,
  /\b[sr]k_(?:live|test)_[a-z0-9]{6,}/i,
  /\bgh[pousr]_[a-z0-9]{20,}/i,
  /\bgithub_pat_\w{20,}/i,
  /\bxox[abposr]-[a-z0-9-]{10,}/i,
  /\bAKIA[0-9A-Z]{16}\b/,
];

/** The start of a `scheme://…` or `file:…` URL. */
const URL_START_PATTERN = /\b(?:[a-z][a-z0-9+.-]*:\/\/|file:)/i;

/** Closing punctuation that belongs to the surrounding text, not the URL. */
const TRAILING_PUNCTUATION_PATTERN = /[)\]}>,.;:'"]+$/;

/** Opening punctuation left dangling when what follows it is dropped. */
const DANGLING_OPENER_PATTERN = /[\s([{<:,;?'"&|-]+$/;

/** A `key=` or `key:` in plain text. `User ID` and `User Name` may hold a space. */
const KEY_PATTERN =
  /(^|[^a-z0-9_.-])([a-z][a-z0-9_.-]*(?: (?:id|name))?)\s*[=:]/gi;

/**
 * Whole words (or `_`/`-`/`.`-separated parts of a key) that hold a secret.
 * Short words only match a whole part, so `Turkey:`, `Bypass:` and `OAuth:`
 * are not cut while `key:`, `access_key=` and `x-api-key:` are.
 */
const SECRET_KEY_PARTS = new Set([
  "accesskey",
  "apikey",
  "auth",
  "credential",
  "credentials",
  "key",
  "pass",
  "passwd",
  "password",
  "pw",
  "pwd",
  "secret",
  "secrets",
  "token",
]);

/** Long, unambiguous words that hold a secret wherever they appear in a key. */
const SECRET_KEY_WORD_PATTERN =
  /password|passwd|secret|token|credential|apikey|accesskey|privatekey|authorization/;

/** Keys that hold a user name. */
const USER_KEYS = new Set(["login", "uid", "user", "userid", "username"]);

/**
 * `Bearer <token>`. A token holds a digit or token punctuation, or is long,
 * so a name such as `Bearer Analytics` is kept.
 */
const BEARER_PATTERN = /(^|[^a-z0-9])bearer\s+(?=\S*[0-9._~+/=-]|[a-z]{20,})/i;

function isSecretKey(key: string): boolean {
  const lower = key.toLowerCase();
  const compact = lower.replace(/[\s_.-]/g, "");

  return (
    USER_KEYS.has(compact) ||
    lower.split(/[\s_.-]+/).some((part) => SECRET_KEY_PARTS.has(part)) ||
    SECRET_KEY_WORD_PATTERN.test(compact)
  );
}

/**
 * Where the first secret in plain text starts: a key that holds a secret or a
 * user name, followed by `=` or `:`, a `Bearer` token, or a keyless token
 * (`TOKEN_PATTERNS`).
 *
 * @returns the index to cut at, or `-1` when there is none.
 */
function findSecret(text: string): number {
  let cut = -1;

  for (const match of text.matchAll(KEY_PATTERN)) {
    if (isSecretKey(match[2] ?? "")) {
      cut = (match.index ?? 0) + (match[1] ?? "").length;
      break;
    }
  }

  const bearer = BEARER_PATTERN.exec(text);

  if (bearer) {
    const index = bearer.index + (bearer[1] ?? "").length;
    cut = cut === -1 ? index : Math.min(cut, index);
  }

  for (const pattern of TOKEN_PATTERNS) {
    const token = pattern.exec(text);

    if (token) {
      cut = cut === -1 ? token.index : Math.min(cut, token.index);
    }
  }

  return cut;
}

function formatText(text: string): string {
  const start = URL_START_PATTERN.exec(text);
  const head = start ? text.slice(0, start.index) : text;
  const secret = findSecret(head);

  // A secret's value may hold spaces, quotes or a URL, so nothing after its
  // key can be shown.
  if (secret !== -1) {
    return formatPlainText(head.slice(0, secret)).replace(
      DANGLING_OPENER_PATTERN,
      "",
    );
  }

  if (!start) {
    return formatPlainText(text);
  }

  const before = formatPlainText(text.slice(0, start.index));
  const rest = text.slice(start.index);
  const [token = ""] = /^\S*/.exec(rest) ?? [];
  const trailing = TRAILING_PUNCTUATION_PATTERN.exec(token)?.[0] ?? "";
  const url = token.slice(0, token.length - trailing.length);
  const after = rest.slice(token.length);
  const formatted = formatUrl(url);

  // A malformed password can hold spaces, so an `@` later in the text may
  // still belong to this URL's credentials. Neither case can be read safely.
  if (formatted === null || after.includes("@")) {
    return before.replace(DANGLING_OPENER_PATTERN, "");
  }

  return `${before}${formatted}${trailing}${formatText(after)}`;
}

const HOST_KEYS = new Set([
  "address",
  "addr",
  "datasource",
  "host",
  "hostaddr",
  "hostname",
  "networkaddress",
  "server",
]);
const PORT_KEYS = new Set(["port"]);
const DATABASE_KEYS = new Set(["database", "db", "dbname", "initialcatalog"]);

/** ADO.NET: `Key Name=value;`, values optionally quoted (`""`/`''` escapes). */
const SEMICOLON_PAIR_PATTERN =
  /[\s;]*([A-Za-z][\w .-]*?)\s*=\s*(?:"((?:[^"]|"")*)"|'((?:[^']|'')*)'|([^;"']*?))\s*(?:;|$)/y;

/** libpq: `key=value` separated by whitespace, values optionally quoted. */
const SPACE_PAIR_PATTERN =
  /\s*([A-Za-z][\w.-]*)\s*=\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|([^\s'"]*))(?=\s|$)\s*/y;

/**
 * Reads a whole-label key=value connection string.
 *
 * @returns `undefined` when the label is not one, else the label built from
 * its host, port and database (or `null` when it names neither).
 */
function formatConnectionString(text: string): string | null | undefined {
  const pairs = parsePairs(
    text,
    text.includes(";") ? SEMICOLON_PAIR_PATTERN : SPACE_PAIR_PATTERN,
  );

  if (
    !pairs ||
    !pairs.some(
      ([key]) =>
        HOST_KEYS.has(key) ||
        PORT_KEYS.has(key) ||
        DATABASE_KEYS.has(key) ||
        USER_KEYS.has(key) ||
        isSecretKey(key),
    )
  ) {
    return undefined;
  }

  const find = (keys: Set<string>) =>
    pairs.find(([key, value]) => keys.has(key) && value.length > 0)?.[1];
  let host = find(HOST_KEYS)?.replace(/^tcp:/i, "");
  let port = find(PORT_KEYS);
  const database = find(DATABASE_KEYS);

  // SQL Server writes the port after a comma: `Server=tcp:host,1433`.
  const hostPort = host ? /^(.*),(\d+)$/.exec(host) : null;

  if (hostPort) {
    host = hostPort[1];
    port ??= hostPort[2];
  }

  const label = host
    ? `${host}${port ? `:${port}` : ""}${database ? `/${database}` : ""}`
    : database;

  // The fields are plain text too, so they get the same cleaning.
  return label ? formatText(label) || null : null;
}

function parsePairs(
  text: string,
  pattern: RegExp,
): Array<[key: string, value: string]> | undefined {
  const pairs: Array<[string, string]> = [];
  let index = 0;

  while (index < text.length) {
    if (/^[\s;]*$/.test(text.slice(index))) {
      break;
    }

    pattern.lastIndex = index;
    const match = pattern.exec(text);

    if (!match || pattern.lastIndex === index) {
      return undefined;
    }

    const [, key = "", doubleQuoted, singleQuoted, bare] = match;
    pairs.push([
      key.toLowerCase().replace(/[\s_.-]/g, ""),
      (doubleQuoted ?? singleQuoted ?? bare ?? "").trim(),
    ]);
    index = pattern.lastIndex;
  }

  return pairs.length > 0 ? pairs : undefined;
}

function formatUrl(token: string): string | null {
  let url: URL;

  try {
    url = new URL(token);
  } catch {
    return null;
  }

  const path = safeDecode(url.pathname).replace(/\/+$/, "");

  // The parser ends the credentials at the last `@` before the path. An `@`
  // after that means part of a malformed password was read as host or path.
  if (`${path}${url.search}${url.hash}`.includes("@")) {
    return null;
  }

  if (url.host) {
    return `${url.host}${path}`;
  }

  // Host-less URLs (`file:./dev.db`) name a file: keep the last segment.
  return path.split("/").pop() ?? "";
}

function formatPlainText(text: string): string {
  return text
    .split(/(\s+)/)
    .map((word) =>
      // `user:password@…`: the password may hold `@` too, so drop the word.
      /:[^@]*@/.test(word) ? "" : word.replace(/\?\S*=\S*/, ""),
    )
    .join("");
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
