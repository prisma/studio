export const REDACTED = "[redacted]";

/** Words that, at the end of a name, mark its value as a secret. */
const SECRET_WORD =
  "(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)";

/**
 * Everything between `scheme://` and the last `@` before the host, stopping at
 * a double quote so a URL inside JSON text never swallows the next field. The
 * lookbehind, rather than `\b`, keeps it linear on long runs of scheme
 * characters such as `a.a.a.`.
 */
const URL_USERINFO = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s/?#"`]*@/gi;
/**
 * `password=...`, `PGPASSWORD=...`, `GITHUB_TOKEN: ...`. A quoted value runs
 * to its closing quote, past escaped quotes and past a backslash before a
 * line break (`[\s\S]`, because `.` stops at one); an unquoted one to the
 * next space, `&`, `;`, `,` or quote.
 */
const SECRET_ASSIGNMENT = new RegExp(
  `\\b(\\w*${SECRET_WORD})(\\s*[=:]\\s*)("(?:[^"\\\\]|\\\\[\\s\\S])*"|'(?:[^'\\\\]|\\\\[\\s\\S])*'|[^\\s&;,'"]+)`,
  "gi",
);
/** `"password": "..."`, `"dbPassword": "..."`, `"db-password": "..."` */
const JSON_SECRET_FIELD = new RegExp(
  `("[\\w-]*${SECRET_WORD}"\\s*:\\s*)"(?:[^"\\\\]|\\\\[\\s\\S])*"`,
  "gi",
);
const BEARER = /\b(bearer)\s+[a-z0-9._~+/-]+=*/gi;
/** Object keys, lowercased without `_` and `-`, whose values are replaced. */
const SECRET_KEY_NAME =
  /(password|passwd|pwd|secret|token|apikey|accesskey|privatekey|rolekey|authorization|connectionstring|databaseurl)$/;

/**
 * Removes credentials from text before it reaches a log, a results file or a
 * CI artifact: the user and password in URLs (`postgres://user:pass@host`),
 * `password=...`-style assignments, JSON password fields, bearer tokens, and
 * every string in `knownSecrets` wherever it appears.
 */
export function redactSecrets(
  text: string,
  knownSecrets: readonly string[] = [],
): string {
  let redacted = text;

  for (const secret of knownSecrets) {
    if (secret.length > 0) {
      redacted = redacted.split(secret).join(REDACTED);
    }
  }

  return redacted
    .replace(URL_USERINFO, `$1${REDACTED}@`)
    .replace(JSON_SECRET_FIELD, `$1"${REDACTED}"`)
    .replace(SECRET_ASSIGNMENT, `$1$2${REDACTED}`)
    .replace(BEARER, `$1 ${REDACTED}`);
}

/**
 * Returns a copy of `value` with every string passed through `redactSecrets`
 * and the values of secret-named keys (`password`, `token`, ...)
 * replaced entirely.
 */
export function redactDeep<T>(
  value: T,
  knownSecrets: readonly string[] = [],
): T {
  return redactValue(value, knownSecrets) as T;
}

function redactValue(value: unknown, knownSecrets: readonly string[]): unknown {
  if (typeof value === "string") {
    return redactSecrets(value, knownSecrets);
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, knownSecrets));
  }

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        isSecretKey(key) && item != null
          ? REDACTED
          : redactValue(item, knownSecrets),
      ]),
    );
  }

  return value;
}

function isSecretKey(key: string): boolean {
  return SECRET_KEY_NAME.test(key.toLowerCase().replace(/[_-]/g, ""));
}

/**
 * Throws when any known secret still appears in `text`, as written or as JSON
 * escapes it (a `"` becomes `\"`). Run on serialized output as a last check,
 * after redaction.
 */
export function assertNoKnownSecrets(
  text: string,
  knownSecrets: readonly string[],
): void {
  for (const secret of knownSecrets) {
    const escaped = JSON.stringify(secret).slice(1, -1);

    if (
      secret.length > 0 &&
      (text.includes(secret) || text.includes(escaped))
    ) {
      throw new Error(
        "Refusing to write output that still contains a credential",
      );
    }
  }
}

/**
 * The password of a connection URL, decoded and percent-encoded the way the
 * URL parser writes it, for `knownSecrets`. Returns an empty list for a value
 * that is not a URL or whose password is not valid percent-encoding (the
 * guard refuses those).
 */
export function getConnectionSecrets(connectionString: string): string[] {
  try {
    const url = new URL(connectionString);
    return [decodeURIComponent(url.password), url.password].filter(
      (secret) => secret.length > 0,
    );
  } catch {
    return [];
  }
}
