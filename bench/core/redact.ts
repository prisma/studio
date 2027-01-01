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
/**
 * Common credential formats, recognized by how they start. Each alternative
 * reads a run of characters at most once, which keeps it linear.
 */
const CREDENTIAL_FORMAT = new RegExp(
  [
    // GitHub. An installation token is `ghs_<app id>_<JWT>`.
    "gh[opsur]_(?:\\d+_)?[A-Za-z0-9]{16}[\\w.-]*",
    "github_pat_\\w{20,}",
    // AWS access key IDs, permanent and temporary.
    "(?:AKIA|ASIA)[A-Z0-9]{16,}",
    // Stripe. Long enough to leave text such as `task_test_rows5m` alone.
    "[rs]k_(?:org_)?(?:live|test)_[A-Za-z0-9]{20,}",
    "whsec_[A-Za-z0-9+/=]{16,}",
    // Slack.
    "(?:xoxe\\.)?(?:xox[a-z]|xwfp|xapp-\\d-[A-Z0-9]{8,})-[\\w%+/=-]{10,}",
    // base64url-encoded JSON, such as a JWT.
    "eyJ[\\w-]{10,}(?:\\.[\\w-]*)*",
  ].join("|"),
  "g",
);
/** Names of environment variables whose values are replaced. */
const SECRET_VARIABLE = new RegExp(`${SECRET_WORD}$`, "i");
/** These end in a secret word too, but hold the shell's folders. */
const FOLDER_VARIABLES = new Set(["PWD", "OLDPWD"]);
/**
 * Shorter values of environment variables also match ordinary text, as for
 * `MIN_PASSWORD_LENGTH` in `postgres.ts`.
 */
const MIN_VARIABLE_LENGTH = 12;
/** Object keys, lowercased without `_` and `-`, whose values are replaced. */
const SECRET_KEY_NAME =
  /(password|passwd|pwd|secret|token|apikey|accesskey|privatekey|rolekey|authorization|connectionstring|databaseurl)$/;

/**
 * Removes credentials from text before it reaches a log, a results file or a
 * CI artifact: the user and password in URLs (`postgres://user:pass@host`),
 * `password=...`-style assignments, JSON password fields, bearer tokens,
 * common credential formats, every string in `knownSecrets`, and the values
 * of environment variables whose names end in a secret word.
 */
export function redactSecrets(
  text: string,
  knownSecrets: readonly string[] = [],
): string {
  return createRedactor(knownSecrets)(text);
}

/** Reads the environment at most once, for redacting many strings. */
function createRedactor(
  knownSecrets: readonly string[],
): (text: string) => string {
  const start = (text: string) => redactShapes(replaceAll(text, knownSecrets));
  // Environment values come second, because one can also be the name a shape
  // looks for. By then the text holds them as `start` leaves them: a shape
  // may have replaced only their first part, up to a `&` for example.
  const getValues = () =>
    getEnvironmentSecrets()
      .flatMap((value) => [
        value,
        ...["", "token=", "Bearer ", "a://"].map((before) =>
          start(before + value).slice(before.length),
        ),
        // Between quotes, a shape stops at the value's own quote.
        ...["'", '"']
          .filter((quote) => value.includes(quote))
          .map((quote) => start(`token=${quote}${value}`).slice(6)),
      ])
      // So that a value that contains another one is replaced whole.
      .sort((a, b) => b.length - a.length);
  let values: string[] | undefined;

  return (text) => {
    const started = start(text);
    // Most object keys are too short to hold an environment value.
    const isShort = text.length < MIN_VARIABLE_LENGTH;
    const redacted = replaceAll(
      started,
      isShort ? [] : (values ??= getValues()),
    ).replace(CREDENTIAL_FORMAT, REDACTED);

    return redacted === text ? text : settleShapes(redacted);
  };
}

/**
 * Repeats the shapes until nothing changes. A replaced value can complete one,
 * and `bench/history` refuses a file that redacting again would change.
 */
function settleShapes(text: string): string {
  const redacted = redactShapes(text);

  return redacted === text ? text : settleShapes(redacted);
}

function redactShapes(text: string): string {
  return text
    .replace(URL_USERINFO, `$1${REDACTED}@`)
    .replace(JSON_SECRET_FIELD, `$1"${REDACTED}"`)
    .replace(SECRET_ASSIGNMENT, `$1$2${REDACTED}`)
    .replace(BEARER, `$1 ${REDACTED}`);
}

function replaceAll(text: string, secrets: readonly string[]): string {
  return secrets
    .filter((secret) => secret.length > 0)
    .reduce((redacted, secret) => redacted.split(secret).join(REDACTED), text);
}

/**
 * The values of environment variables whose names end in a secret word, as
 * written and percent-encoded.
 */
function getEnvironmentSecrets(): string[] {
  return Object.keys(process.env)
    .filter((name) => SECRET_VARIABLE.test(name) && !FOLDER_VARIABLES.has(name))
    .map((name) => process.env[name]?.trim() ?? "")
    .filter((value) => value.length >= MIN_VARIABLE_LENGTH)
    .flatMap((value) => [value, encodeURIComponent(value)]);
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
  return redactValue(value, createRedactor(knownSecrets)) as T;
}

function redactValue(
  value: unknown,
  redact: (text: string) => string,
): unknown {
  if (typeof value === "string") {
    return redact(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, redact));
  }

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        isSecretKey(key) && item != null ? REDACTED : redactValue(item, redact),
      ]),
    );
  }

  return value;
}

function isSecretKey(key: string): boolean {
  return SECRET_KEY_NAME.test(key.toLowerCase().replace(/[_-]/g, ""));
}

/**
 * Throws when a common credential format, a known secret or the value of a
 * secret-named environment variable still appears in `text`, the last two as
 * written or as JSON escapes them (a `"` becomes `\"`). Run on serialized
 * output as a last check, after redaction.
 */
export function assertNoKnownSecrets(
  text: string,
  knownSecrets: readonly string[],
): void {
  const isPresent = (secret: string) =>
    secret.length > 0 &&
    (text.includes(secret) ||
      text.includes(JSON.stringify(secret).slice(1, -1)));

  if (
    text.search(CREDENTIAL_FORMAT) !== -1 ||
    [...knownSecrets, ...getEnvironmentSecrets()].some(isPresent)
  ) {
    throw new Error(
      "Refusing to write output that still contains a credential",
    );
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
