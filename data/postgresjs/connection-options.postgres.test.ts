import { lookup } from "node:dns/promises";

import postgres from "postgres";
import { beforeAll, describe, expect, it } from "vitest";

import { createPostgresAdapter } from "../postgres-core/adapter";
import { createPostgresJSConnectionConfig, createPostgresJSExecutor } from ".";

/**
 * Connects to real PostgreSQL servers through createPostgresJSConnectionConfig,
 * the way Studio hosts (the Prisma CLI, the demo) do.
 *
 * - STUDIO_POSTGRES_TEST_URL: a server without TLS, e.g.
 *   postgres://postgres@127.0.0.1:5432/postgres
 * - STUDIO_POSTGRES_TLS_TEST_URL: a server with TLS on, reached through the
 *   host name `localhost`, whose certificate names only `localhost` and is
 *   signed by a private CA, e.g. postgres://postgres@localhost:5433/postgres.
 *   The host name check is tested by reaching the same server as
 *   `studio-test.localhost`. macOS and systemd-resolved resolve every
 *   `*.localhost` name to the loopback address; elsewhere, add
 *   `127.0.0.1 studio-test.localhost` to /etc/hosts. The TLS tests stop with
 *   that instruction when the name doesn't resolve.
 * - STUDIO_POSTGRES_TLS_TEST_ROOTCERT: the path of that private CA certificate.
 *
 * Without these variables the tests are skipped.
 */
const PLAIN_URL = process.env.STUDIO_POSTGRES_TEST_URL;
const TLS_URL = process.env.STUDIO_POSTGRES_TLS_TEST_URL;
const TLS_ROOTCERT = process.env.STUDIO_POSTGRES_TLS_TEST_ROOTCERT;

const describePlain = PLAIN_URL ? describe : describe.skip;
const describeTls = TLS_URL && TLS_ROOTCERT ? describe : describe.skip;
const OTHER_HOST_NAME = "studio-test.localhost";

function withQuery(url: string, query: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${query}`;
}

async function connectAndQuery(url: string, sql: string) {
  const config = createPostgresJSConnectionConfig(url);
  const client = postgres(config.connectionString, {
    ...config.options,
    connect_timeout: 10,
    max: 1,
    onnotice: () => {},
  });

  try {
    const [error, rows] = await createPostgresJSExecutor(client).execute({
      parameters: [],
      sql,
    });

    return { client, error, rows };
  } finally {
    await client.end({ timeout: 5 });
  }
}

describePlain("uselibpqcompat against a real PostgreSQL server", () => {
  it.each(["uselibpqcompat=true", "sslmode=disable&uselibpqcompat=true"])(
    "connects with ?%s",
    async (query) => {
      const { error, rows } = await connectAndQuery(
        withQuery(PLAIN_URL!, query),
        "select current_database() as db",
      );

      expect(error).toBeNull();
      expect(rows).toHaveLength(1);
    },
  );

  it("introspects the database with ?uselibpqcompat=true", async () => {
    const config = createPostgresJSConnectionConfig(
      withQuery(PLAIN_URL!, "uselibpqcompat=true"),
    );
    const client = postgres(config.connectionString, {
      ...config.options,
      connect_timeout: 10,
      max: 1,
      onnotice: () => {},
    });

    try {
      const adapter = createPostgresAdapter({
        executor: createPostgresJSExecutor(client),
      });
      const [error, introspection] = await adapter.introspect({});

      expect(error).toBeNull();
      expect(introspection?.schemas).toHaveProperty("public");
    } finally {
      await client.end({ timeout: 5 });
    }
  });

  it("does not fall back to plaintext for sslmode=prefer&uselibpqcompat=false", async () => {
    // node-postgres reads prefer as verify-full unless uselibpqcompat=true,
    // so this server without TLS must be refused.
    const { error } = await connectAndQuery(
      withQuery(PLAIN_URL!, "sslmode=prefer&uselibpqcompat=false"),
      "select 1",
    );

    expect(error).not.toBeNull();
  });

  it("still applies real server settings next to uselibpqcompat", async () => {
    const { error, rows } = await connectAndQuery(
      withQuery(
        PLAIN_URL!,
        "application_name=studio-prs-1468&uselibpqcompat=true&options=-c%20search_path%3Dprs_1468",
      ),
      "select current_setting('application_name') as app, current_setting('search_path') as search_path",
    );

    expect(error).toBeNull();
    expect(rows).toEqual([{ app: "studio-prs-1468", search_path: "prs_1468" }]);
  });
});

describeTls("uselibpqcompat with TLS against a real PostgreSQL server", () => {
  const sslInUse = "select ssl from pg_stat_ssl where pid = pg_backend_pid()";
  const rootcert = encodeURIComponent(TLS_ROOTCERT ?? "");
  const tlsUrlByOtherName = (() => {
    if (!TLS_URL) {
      return "";
    }

    const url = new URL(TLS_URL);
    url.hostname = OTHER_HOST_NAME;
    return url.toString();
  })();

  beforeAll(async () => {
    try {
      await lookup(OTHER_HOST_NAME);
    } catch {
      throw new Error(
        `${OTHER_HOST_NAME} must resolve to this machine for the host name tests. Add "127.0.0.1 ${OTHER_HOST_NAME}" to /etc/hosts.`,
      );
    }
  });

  it("encrypts without verifying for sslmode=require&uselibpqcompat=true", async () => {
    // The server's CA is private, so this only connects because libpq's
    // sslmode=require does not verify the certificate.
    const { error, rows } = await connectAndQuery(
      withQuery(TLS_URL!, "sslmode=require&uselibpqcompat=true"),
      sslInUse,
    );

    expect(error).toBeNull();
    expect(rows).toEqual([{ ssl: true }]);
  });

  it("refuses an untrusted certificate for sslmode=verify-full&uselibpqcompat=true", async () => {
    const { error } = await connectAndQuery(
      withQuery(TLS_URL!, "sslmode=verify-full&uselibpqcompat=true"),
      sslInUse,
    );

    expect([
      "SELF_SIGNED_CERT_IN_CHAIN",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    ]).toContain((error as { code?: string } | null)?.code);
  });

  it("connects for sslmode=verify-full with the right sslrootcert and uselibpqcompat=true", async () => {
    const { error, rows } = await connectAndQuery(
      withQuery(
        TLS_URL!,
        `sslmode=verify-full&sslrootcert=${rootcert}&uselibpqcompat=true`,
      ),
      sslInUse,
    );

    expect(error).toBeNull();
    expect(rows).toEqual([{ ssl: true }]);
  });

  it("checks the host name for sslmode=verify-full with sslrootcert and uselibpqcompat=true", async () => {
    // The certificate names `localhost`, not `studio-test.localhost`.
    const { error } = await connectAndQuery(
      withQuery(
        tlsUrlByOtherName,
        `sslmode=verify-full&sslrootcert=${rootcert}&uselibpqcompat=true`,
      ),
      sslInUse,
    );

    expect(error).toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
  });

  it("skips the host name check for sslmode=verify-ca with sslrootcert and uselibpqcompat=true", async () => {
    const { error, rows } = await connectAndQuery(
      withQuery(
        tlsUrlByOtherName,
        `sslmode=verify-ca&sslrootcert=${rootcert}&uselibpqcompat=true`,
      ),
      sslInUse,
    );

    expect(error).toBeNull();
    expect(rows).toEqual([{ ssl: true }]);
  });

  it("refuses an untrusted certificate for sslmode=require&uselibpqcompat=false", async () => {
    const { error } = await connectAndQuery(
      withQuery(TLS_URL!, "sslmode=require&uselibpqcompat=false"),
      sslInUse,
    );

    expect([
      "SELF_SIGNED_CERT_IN_CHAIN",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    ]).toContain((error as { code?: string } | null)?.code);
  });

  it("checks the host name for sslmode=require with sslrootcert and uselibpqcompat=false", async () => {
    const { error } = await connectAndQuery(
      withQuery(
        tlsUrlByOtherName,
        `sslmode=require&sslrootcert=${rootcert}&uselibpqcompat=false`,
      ),
      sslInUse,
    );

    expect(error).toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
  });

  it("connects for sslmode=require with the right sslrootcert and uselibpqcompat=false", async () => {
    const { error, rows } = await connectAndQuery(
      withQuery(
        TLS_URL!,
        `sslmode=require&sslrootcert=${rootcert}&uselibpqcompat=false`,
      ),
      sslInUse,
    );

    expect(error).toBeNull();
    expect(rows).toEqual([{ ssl: true }]);
  });

  it("parses sslmode with the URL parser postgres.js uses", async () => {
    const { error } = await connectAndQuery(
      `${withQuery(TLS_URL!, "sslmode=verify-full&uselibpqcompat=true")}#section-2`,
      sslInUse,
    );

    expect([
      "SELF_SIGNED_CERT_IN_CHAIN",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    ]).toContain((error as { code?: string } | null)?.code);
  });

  it("refuses sslmode written after # before connecting", () => {
    expect(() =>
      createPostgresJSConnectionConfig(
        `${withQuery(TLS_URL!, "sslmode=verify-full&uselibpqcompat=true")}#&sslmode=require`,
      ),
    ).toThrow(/comes after "#"/);
  });
});
