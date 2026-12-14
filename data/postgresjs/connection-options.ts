import { readFileSync } from "node:fs";

/**
 * The libpq SSL parameters that reference local client-side files or secrets.
 * postgres.js does not understand these and would forward them to the server
 * as runtime configuration parameters, which the server rejects with
 * `unrecognized configuration parameter "sslrootcert"` (prisma/studio#1433).
 */
const SSL_FILE_PARAMETERS = [
  "sslcert",
  "sslkey",
  "sslpassword",
  "sslrootcert",
] as const;

type SslFileParameter = (typeof SSL_FILE_PARAMETERS)[number];

/**
 * Query parameters that configure the client and are not server settings.
 * They are removed from the connection string and never sent to the server.
 *
 * postgres.js consumes its own options (`sslmode`, `connect_timeout`, ...) and
 * sends every other query parameter to the server as a runtime setting. That
 * is how real settings such as `application_name`, `statement_timeout` or
 * `options=-c search_path=...` reach the server, so unknown parameters are
 * passed through on purpose. A client-only parameter left in the string makes
 * the server reject the connection with `unrecognized configuration parameter`.
 *
 * - `uselibpqcompat` (node-postgres) chooses between two meanings of
 *   `sslmode`. With `uselibpqcompat=true` it asks for the libpq meanings,
 *   which postgres.js and this module already give `sslmode`: `require`
 *   encrypts without verifying the certificate (unless `sslrootcert` is
 *   given, which makes it `verify-ca`), and `verify-full` verifies the
 *   certificate chain and the host name. With any other value node-postgres
 *   verifies the chain and the host name for every mode except `disable`, so
 *   that is what Studio does too (see `applyNodePostgresSslMode`). A
 *   connection string without the flag keeps the libpq meanings.
 */
const CLIENT_ONLY_PARAMETERS = ["uselibpqcompat"] as const;

/**
 * The `sslmode` values accepted by libpq.
 */
const SSL_MODES = [
  "disable",
  "allow",
  "prefer",
  "require",
  "verify-ca",
  "verify-full",
] as const;

type SslMode = (typeof SSL_MODES)[number];

function isSslMode(value: string): value is SslMode {
  return (SSL_MODES as readonly string[]).includes(value);
}

/**
 * The `sslmode` values node-postgres treats as `verify-full` unless
 * `uselibpqcompat=true`.
 */
const NODE_POSTGRES_VERIFY_FULL_MODES: readonly string[] = [
  "allow",
  "prefer",
  "require",
  "verify-ca",
];

/**
 * Gives `sslmode` its node-postgres meaning when `uselibpqcompat` is present
 * with any value but `true` (node-postgres reads the last occurrence and
 * compares it with "true" exactly): every mode except `disable` verifies the
 * certificate chain and the host name.
 */
function applyNodePostgresSslMode(
  parameters: URLSearchParams,
): URLSearchParams {
  const libpqCompat = parameters.getAll("uselibpqcompat").at(-1);

  if (libpqCompat === undefined || libpqCompat === "true") {
    return parameters;
  }

  const sslMode = parameters.getAll("sslmode").at(-1);

  if (sslMode === undefined) {
    // node-postgres turns SSL file parameters into TLS options that verify
    // the certificate and the host name.
    return SSL_FILE_PARAMETERS.some((parameter) => parameters.has(parameter))
      ? new URLSearchParams([...parameters, ["sslmode", "verify-full"]])
      : parameters;
  }

  if (!NODE_POSTGRES_VERIFY_FULL_MODES.includes(sslMode)) {
    return parameters;
  }

  // Same result as `parameters.set("sslmode", "verify-full")`.
  let replaced = false;
  const entries: [string, string][] = [];

  for (const [name, value] of parameters) {
    if (name !== "sslmode") {
      entries.push([name, value]);
    } else if (!replaced) {
      entries.push([name, "verify-full"]);
      replaced = true;
    }
  }

  return new URLSearchParams(entries);
}

/**
 * Same result as calling `parameters.delete(name)` for each name.
 * `URLSearchParams.delete` takes time proportional to the number of
 * parameters for each occurrence it removes, so a repeated parameter would
 * make it quadratic.
 */
function withoutParameters(
  parameters: URLSearchParams,
  names: readonly string[],
): URLSearchParams {
  return new URLSearchParams(
    [...parameters].filter(([name]) => !names.includes(name)),
  );
}

export interface PostgresJSSslOptions {
  ca?: string;
  cert?: string;
  checkServerIdentity?: () => undefined;
  key?: string;
  passphrase?: string;
  rejectUnauthorized?: boolean;
}

export interface PostgresJSConnectionConfig {
  /**
   * The connection string with client-side SSL parameters and client-only
   * parameters (such as `uselibpqcompat`) removed so
   * postgres.js does not forward them to the server.
   */
  connectionString: string;
  /**
   * postgres.js client options derived from the consumed SSL parameters.
   * Spread these into the options passed to `postgres()`.
   */
  options: { ssl?: false | PostgresJSSslOptions | "verify-full" };
}

export interface PostgresJSConnectionConfigDependencies {
  readFile?: (path: string) => string;
}

/**
 * Applies the input clean-up `new URL` does before parsing: it trims leading
 * and trailing spaces and control characters, and removes ASCII tabs and
 * newlines anywhere in the string.
 */
function normalizeLikeUrlParser(value: string): string {
  let start = 0;
  let end = value.length;

  while (start < end && value.charCodeAt(start) <= 0x20) {
    start += 1;
  }

  while (end > start && value.charCodeAt(end - 1) <= 0x20) {
    end -= 1;
  }

  return value.slice(start, end).replace(/[\t\n\r]/g, "");
}

/**
 * Connection parameters that change TLS or how other parameters are read.
 * postgres.js ignores everything after `#`, so one of these written there
 * would be dropped without any error.
 */
const PARAMETERS_REFUSED_AFTER_HASH: readonly string[] = [
  "ssl",
  "sslmode",
  ...SSL_FILE_PARAMETERS,
  ...CLIENT_ONLY_PARAMETERS,
];

function assertNoParametersAfterHash(fragment: string): void {
  for (const [name] of new URLSearchParams(fragment.replaceAll("?", "&"))) {
    if (PARAMETERS_REFUSED_AFTER_HASH.includes(name)) {
      throw new Error(
        `Connection parameter "${name}" comes after "#", where it is not read. Move it before the "#", or write a "#" inside a value as "%23".`,
      );
    }
  }
}

function withQuery(base: string, query: string, suffix: string): string {
  if (query) {
    return `${base}?${query}${suffix}`;
  }

  if (suffix) {
    return `${base}${suffix}`;
  }

  // Without a query, characters before the `?` would end the string, and
  // `new URL` would trim them. Encode them as `new URL` does inside a path.
  let end = base.length;

  while (end > 0 && base.charCodeAt(end - 1) <= 0x20) {
    end -= 1;
  }

  return `${base.slice(0, end)}${encodeURIComponent(base.slice(end))}`;
}

/**
 * Translates a PostgreSQL connection string into postgres.js client options,
 * consuming the standard libpq SSL parameters (`sslrootcert`, `sslcert`,
 * `sslkey`, `sslpassword`, and `sslmode` when needed) client-side instead of
 * letting postgres.js forward them to the server as runtime configuration
 * parameters. Client-only parameters such as `uselibpqcompat` are removed as
 * well (see `CLIENT_ONLY_PARAMETERS`).
 *
 * Connection strings without such parameters are returned unchanged;
 * postgres.js already consumes `sslmode` on its own.
 */
export function createPostgresJSConnectionConfig(
  connectionString: string,
  dependencies: PostgresJSConnectionConfigDependencies = {},
): PostgresJSConnectionConfig {
  const readFile =
    dependencies.readFile ?? ((path: string) => readFileSync(path, "utf8"));

  // Match postgres.js, which parses connection strings with `new URL`.
  const url = normalizeLikeUrlParser(connectionString);
  const queryEnd = url.includes("#") ? url.indexOf("#") : url.length;
  const questionMarkIndex = url.indexOf("?");

  assertNoParametersAfterHash(url.slice(queryEnd + 1));

  if (questionMarkIndex === -1 || questionMarkIndex > queryEnd) {
    return { connectionString, options: {} };
  }

  const base = url.slice(0, questionMarkIndex);
  const suffix = url.slice(queryEnd);
  let parameters = applyNodePostgresSslMode(
    new URLSearchParams(url.slice(questionMarkIndex + 1, queryEnd)),
  );

  const removedClientOnlyParameter = CLIENT_ONLY_PARAMETERS.some((parameter) =>
    parameters.has(parameter),
  );

  if (removedClientOnlyParameter) {
    parameters = withoutParameters(parameters, CLIENT_ONLY_PARAMETERS);
  }

  const sslFileValues = new Map<SslFileParameter, string>();

  for (const parameter of SSL_FILE_PARAMETERS) {
    // Later occurrences override earlier ones, matching libpq semantics.
    const value = parameters.getAll(parameter).at(-1);

    if (value !== undefined) {
      sslFileValues.set(parameter, value);
    }
  }

  if (sslFileValues.size === 0) {
    if (!removedClientOnlyParameter) {
      return { connectionString, options: {} };
    }

    const remainingQuery = parameters.toString();

    return {
      connectionString: withQuery(base, remainingQuery, suffix),
      options: {},
    };
  }

  const rawSslMode = parameters.getAll("sslmode").at(-1) ?? null;
  parameters = withoutParameters(parameters, [
    ...SSL_FILE_PARAMETERS,
    "sslmode",
  ]);

  if (rawSslMode !== null && !isSslMode(rawSslMode)) {
    throw new Error(
      `Unsupported "sslmode" connection parameter value "${rawSslMode}". Expected one of: ${SSL_MODES.join(
        ", ",
      )}.`,
    );
  }

  const sslMode: SslMode | null = rawSslMode;

  const useSystemTrustStore = sslFileValues.get("sslrootcert") === "system";

  if (useSystemTrustStore && sslMode !== null && sslMode !== "verify-full") {
    // libpq rejects this combination with "weak sslmode disallowed with
    // system CA" instead of silently weakening or strengthening verification.
    throw new Error(
      `Weak "sslmode" connection parameter value "${sslMode}" is disallowed with "sslrootcert=system". Use sslmode=verify-full.`,
    );
  }

  const remainingQuery = parameters.toString();
  const strippedConnectionString = withQuery(base, remainingQuery, suffix);

  if (sslMode === "disable") {
    return {
      connectionString: strippedConnectionString,
      options: { ssl: false },
    };
  }

  if (sslMode === "allow" || sslMode === "prefer") {
    // libpq negotiates plaintext-first (allow) or TLS-with-plaintext-fallback
    // (prefer). postgres.js only supports that negotiation for its built-in
    // "allow"/"prefer" string modes, which cannot carry custom TLS options,
    // so honoring the file parameters would silently force TLS on. Reject the
    // combination instead of changing the negotiation behavior.
    throw new Error(
      `The "sslmode" connection parameter value "${sslMode}" cannot be combined with the client-side SSL file parameters (sslrootcert, sslcert, sslkey, sslpassword). Use sslmode=require, sslmode=verify-ca, or sslmode=verify-full.`,
    );
  }

  const readSslFile = (parameter: SslFileParameter): string => {
    const path = sslFileValues.get(parameter)!;

    try {
      return readFile(path);
    } catch (error: unknown) {
      throw new Error(
        `Failed to read the file referenced by the "${parameter}" connection parameter ("${path}")`,
        { cause: error },
      );
    }
  };

  const ssl: PostgresJSSslOptions = {};

  if (sslFileValues.has("sslrootcert") && !useSystemTrustStore) {
    ssl.ca = readSslFile("sslrootcert");
  }

  if (sslFileValues.has("sslcert")) {
    ssl.cert = readSslFile("sslcert");
  }

  if (sslFileValues.has("sslkey")) {
    ssl.key = readSslFile("sslkey");
  }

  if (sslFileValues.has("sslpassword")) {
    // sslpassword is the passphrase for the client key, not a file path.
    ssl.passphrase = sslFileValues.get("sslpassword");
  }

  if (sslMode === "verify-full" || useSystemTrustStore) {
    // libpq forces verify-full when sslrootcert=system.
    ssl.rejectUnauthorized = true;
  } else if (ssl.ca !== undefined) {
    // Verify the certificate chain but not the host name. Providing a root
    // certificate upgrades sslmode=require to verify-ca, matching libpq.
    ssl.rejectUnauthorized = true;
    ssl.checkServerIdentity = () => undefined;
  } else if (sslMode === "verify-ca") {
    // Match postgres.js, which verifies sslmode=verify-ca against the system
    // trust store when no root certificate is given.
    ssl.rejectUnauthorized = true;
  } else {
    // sslmode=require (or no sslmode): encrypt without verification.
    ssl.rejectUnauthorized = false;
  }

  return { connectionString: strippedConnectionString, options: { ssl } };
}
