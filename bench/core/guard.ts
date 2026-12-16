import type { Sql } from "postgres";

/**
 * The database comment that marks a database as disposable. The harness sets
 * it on every database it creates. To benchmark a database the harness did
 * not create (for example a CI service container), mark it yourself:
 *
 *   COMMENT ON DATABASE studio_bench IS 'prisma-studio-bench: disposable';
 */
export const DISPOSABLE_DATABASE_COMMENT = "prisma-studio-bench: disposable";

/** Databases that are never used, even when marked. */
const RESERVED_DATABASE_NAMES = new Set(["postgres", "template0", "template1"]);

const ALLOWED_PROTOCOLS = new Set(["postgres:", "postgresql:"]);

export class NotDisposableDatabaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotDisposableDatabaseError";
  }
}

/**
 * Checks a connection string supplied from outside the harness before any
 * connection is made. Only `postgres://` and `postgresql://` URLs that name a
 * host and a database are accepted, and the database must be in the path:
 * postgres.js would let `?database=` or `?dbname=` override it. The error
 * message never repeats the URL.
 */
export function assertUsableConnectionString(connectionString: string): void {
  let url: URL;

  try {
    url = new URL(connectionString);
  } catch {
    throw new NotDisposableDatabaseError(
      "Refusing to connect: STUDIO_BENCH_DATABASE_URL is not a valid URL.",
    );
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new NotDisposableDatabaseError(
      `Refusing to connect: STUDIO_BENCH_DATABASE_URL must start with postgres:// or postgresql://, not ${url.protocol}//.`,
    );
  }

  if (url.hostname.length === 0) {
    throw new NotDisposableDatabaseError(
      "Refusing to connect: STUDIO_BENCH_DATABASE_URL must name a host, for example postgres://user:password@localhost:5432/studio_bench.",
    );
  }

  // postgres.js takes the text between "://" and the first "/" or "?",
  // drops everything up to the first "@", percent-decodes the rest and splits
  // it on commas. Read the host the same way, so an encoded comma (%2C) can't
  // hide a second host.
  const authority =
    connectionString
      .slice(connectionString.indexOf("://") + 3)
      .split(/[?/]/)[0] ?? "";
  let driverHost: string;

  try {
    driverHost = decodeURIComponent(
      authority.slice(authority.indexOf("@") + 1),
    );
  } catch {
    throw new NotDisposableDatabaseError(
      "Refusing to connect: the host in STUDIO_BENCH_DATABASE_URL is not valid percent-encoding.",
    );
  }

  if (url.hostname.includes(",") || driverHost.includes(",")) {
    throw new NotDisposableDatabaseError(
      "Refusing to connect: STUDIO_BENCH_DATABASE_URL must name one host. With several, postgres.js moves on to the next host when a connection fails, so later connections could reach a database the guard never checked.",
    );
  }

  try {
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
  } catch {
    throw new NotDisposableDatabaseError(
      "Refusing to connect: the user name or password in STUDIO_BENCH_DATABASE_URL is not valid percent-encoding.",
    );
  }

  for (const key of url.searchParams.keys()) {
    if (["database", "dbname"].includes(key.toLowerCase())) {
      throw new NotDisposableDatabaseError(
        `Refusing to connect: STUDIO_BENCH_DATABASE_URL must set the database in the URL path, not with ?${key}=.`,
      );
    }
  }

  let databaseName: string;

  try {
    databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  } catch {
    throw new NotDisposableDatabaseError(
      "Refusing to connect: the database name in STUDIO_BENCH_DATABASE_URL is not valid percent-encoding.",
    );
  }

  if (databaseName.length === 0) {
    throw new NotDisposableDatabaseError(
      "Refusing to connect: STUDIO_BENCH_DATABASE_URL must name a database, for example postgres://host/studio_bench.",
    );
  }

  assertNotReserved(databaseName);
}

/**
 * Refuses to go on unless the database `sql` is connected to carries the
 * disposable comment. Run it before seeding and before benchmarking. Any
 * failure to read the comment counts as "not disposable"; the message gives
 * the server's reason. Database errors never contain the password.
 */
export async function assertDisposableDatabase(sql: Sql): Promise<void> {
  let row: { comment: string | null; name: string } | undefined;

  try {
    [row] = await sql<{ comment: string | null; name: string }[]>`
      select
        current_database() as name,
        shobj_description(d.oid, 'pg_database') as comment
      from pg_database d
      where d.datname = current_database()
    `;
  } catch (error) {
    throw new NotDisposableDatabaseError(
      `Refusing to use this database: could not read its comment to check that it is disposable (${error instanceof Error ? error.message : String(error)}).`,
    );
  }

  if (!row) {
    throw new NotDisposableDatabaseError(
      "Refusing to use this database: could not find it in pg_database.",
    );
  }

  assertNotReserved(row.name);

  if (row.comment !== DISPOSABLE_DATABASE_COMMENT) {
    throw new NotDisposableDatabaseError(
      `Refusing to use database "${row.name}": it is not marked disposable. The benchmark drops and creates tables, so it only runs on a database it created or one marked with: COMMENT ON DATABASE "${row.name}" IS '${DISPOSABLE_DATABASE_COMMENT}';`,
    );
  }
}

/**
 * Marks a database the harness has just created. Never call it on a
 * database the harness did not create.
 */
export async function markDatabaseDisposable(
  sql: Sql,
  databaseName: string,
): Promise<void> {
  assertNotReserved(databaseName);
  await sql.unsafe(
    `comment on database ${quoteIdentifier(databaseName)} is '${DISPOSABLE_DATABASE_COMMENT}'`,
  );
}

function assertNotReserved(databaseName: string): void {
  if (RESERVED_DATABASE_NAMES.has(databaseName)) {
    throw new NotDisposableDatabaseError(
      `Refusing to use database "${databaseName}": it is a system database. Use a dedicated database such as studio_bench.`,
    );
  }
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}
