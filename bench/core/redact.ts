export const REDACTED = "[redacted]";

const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@'"`]+@/gi;
const SECRET_ASSIGNMENT =
  /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|sslpassword)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s&;,'"]+)/gi;
const JSON_SECRET_FIELD =
  /("(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|sslpassword)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi;
const BEARER = /\b(bearer)\s+[a-z0-9._~+/-]+=*/gi;
const SECRET_KEY_NAME =
  /^(password|passwd|pwd|secret|token|apikey|api_key|api-key|accesskey|access_key|access-key|sslpassword|authorization|connectionstring|connection_string|databaseurl|database_url)$/i;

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
        SECRET_KEY_NAME.test(key) && item != null
          ? REDACTED
          : redactValue(item, knownSecrets),
      ]),
    );
  }

  return value;
}

/**
 * Throws when any known secret still appears in `text`. Run on serialized
 * output as a last check, after redaction.
 */
export function assertNoKnownSecrets(
  text: string,
  knownSecrets: readonly string[],
): void {
  for (const secret of knownSecrets) {
    if (secret.length > 0 && text.includes(secret)) {
      throw new Error(
        "Refusing to write output that still contains a credential",
      );
    }
  }
}

/**
 * The password of a connection URL, decoded and as written, for
 * `knownSecrets`. Returns an empty list for a value that is not a URL.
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
