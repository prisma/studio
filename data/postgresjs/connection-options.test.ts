import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";

import { createPostgresJSConnectionConfig } from "./connection-options";

type TlsSslOptions = {
  ca?: string;
  cert?: string;
  checkServerIdentity?: () => undefined;
  key?: string;
  passphrase?: string;
  rejectUnauthorized?: boolean;
};

function createReadFileMock(files: Record<string, string>) {
  return vi.fn((path: string) => {
    const contents = files[path];

    if (contents === undefined) {
      throw new Error(`ENOENT: no such file or directory, open '${path}'`);
    }

    return contents;
  });
}

describe("createPostgresJSConnectionConfig", () => {
  it("reproduces the postgres.js behavior of forwarding sslrootcert to the server without translation", () => {
    // Root cause of prisma/studio#1433: postgres.js forwards unknown URL query
    // parameters as server runtime parameters, so the server rejects the
    // connection with `unrecognized configuration parameter "sslrootcert"`.
    const client = postgres(
      "postgres://user:pass@db.example.com:5432/mydb?sslrootcert=/certs/ca.pem",
    );

    expect(
      (client.options as { connection: Record<string, unknown> }).connection
        .sslrootcert,
    ).toBe("/certs/ca.pem");
  });

  it("strips sslrootcert from the connection string and maps it to a client-side CA", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    const config = createPostgresJSConnectionConfig(
      "postgres://user:pass@db.example.com:5432/mydb?sslrootcert=%2Fcerts%2Fca.pem",
      { readFile },
    );

    expect(config.connectionString).toBe(
      "postgres://user:pass@db.example.com:5432/mydb",
    );
    expect(readFile).toHaveBeenCalledWith("/certs/ca.pem");

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.ca).toBe("CA-PEM");
    expect(ssl.rejectUnauthorized).toBe(true);
  });

  it("keeps the translated connection string free of forwarded ssl parameters when passed to postgres.js", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    const config = createPostgresJSConnectionConfig(
      "postgres://user:pass@db.example.com:5432/mydb?sslrootcert=/certs/ca.pem",
      { readFile },
    );

    const client = postgres(config.connectionString, config.options);
    const connection = (
      client.options as { connection: Record<string, unknown> }
    ).connection;

    expect(connection.sslrootcert).toBeUndefined();
    expect(connection.sslcert).toBeUndefined();
    expect(connection.sslkey).toBeUndefined();
    expect(connection.sslpassword).toBeUndefined();
  });

  it("maps sslcert, sslkey, and sslpassword to client certificate options", () => {
    const readFile = createReadFileMock({
      "/certs/ca.pem": "CA-PEM",
      "/certs/client-cert.pem": "CERT-PEM",
      "/certs/client-key.pem": "KEY-PEM",
    });

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslrootcert=/certs/ca.pem&sslcert=/certs/client-cert.pem&sslkey=/certs/client-key.pem&sslpassword=secret",
      { readFile },
    );

    expect(config.connectionString).toBe("postgres://user@db.example.com/mydb");

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.ca).toBe("CA-PEM");
    expect(ssl.cert).toBe("CERT-PEM");
    expect(ssl.key).toBe("KEY-PEM");
    expect(ssl.passphrase).toBe("secret");
  });

  it("preserves unrelated query parameters", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?application_name=studio&sslrootcert=/certs/ca.pem&connect_timeout=10",
      { readFile },
    );

    expect(config.connectionString).toBe(
      "postgres://user@db.example.com/mydb?application_name=studio&connect_timeout=10",
    );
  });

  it("leaves connection strings without client-side ssl file parameters untouched", () => {
    const readFile = createReadFileMock({});

    const plain = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb",
      { readFile },
    );

    expect(plain.connectionString).toBe("postgres://user@db.example.com/mydb");
    expect(plain.options).toEqual({});

    // postgres.js already consumes sslmode by itself; without file parameters
    // there is nothing to translate.
    const sslmodeOnly = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=require",
      { readFile },
    );

    expect(sslmodeOnly.connectionString).toBe(
      "postgres://user@db.example.com/mydb?sslmode=require",
    );
    expect(sslmodeOnly.options).toEqual({});
    expect(readFile).not.toHaveBeenCalled();
  });

  it("verifies the certificate chain but not the host name below sslmode=verify-full", () => {
    // libpq compatibility: providing a root certificate upgrades
    // sslmode=require to verify-ca semantics.
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=require&sslrootcert=/certs/ca.pem",
      { readFile },
    );

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.rejectUnauthorized).toBe(true);
    expect(ssl.checkServerIdentity?.()).toBeUndefined();
  });

  it("performs full verification for sslmode=verify-full", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=verify-full&sslrootcert=/certs/ca.pem",
      { readFile },
    );

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.rejectUnauthorized).toBe(true);
    expect(ssl.checkServerIdentity).toBeUndefined();
  });

  it("verifies the certificate chain without host name checks for sslmode=verify-ca", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=verify-ca&sslrootcert=/certs/ca.pem",
      { readFile },
    );

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.rejectUnauthorized).toBe(true);
    expect(ssl.checkServerIdentity?.()).toBeUndefined();
  });

  it("does not verify the server certificate for sslmode=require without a root certificate", () => {
    const readFile = createReadFileMock({
      "/certs/client-cert.pem": "CERT-PEM",
      "/certs/client-key.pem": "KEY-PEM",
    });

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=require&sslcert=/certs/client-cert.pem&sslkey=/certs/client-key.pem",
      { readFile },
    );

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.cert).toBe("CERT-PEM");
    expect(ssl.key).toBe("KEY-PEM");
    expect(ssl.rejectUnauthorized).toBe(false);
  });

  it("uses the system trust store with full verification for sslrootcert=system", () => {
    const readFile = createReadFileMock({});

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslrootcert=system",
      { readFile },
    );

    expect(config.connectionString).toBe("postgres://user@db.example.com/mydb");
    expect(readFile).not.toHaveBeenCalled();

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.ca).toBeUndefined();
    expect(ssl.rejectUnauthorized).toBe(true);
    expect(ssl.checkServerIdentity).toBeUndefined();
  });

  it("accepts sslmode=verify-full together with sslrootcert=system", () => {
    const readFile = createReadFileMock({});

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=verify-full&sslrootcert=system",
      { readFile },
    );

    expect(config.connectionString).toBe("postgres://user@db.example.com/mydb");

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.ca).toBeUndefined();
    expect(ssl.rejectUnauthorized).toBe(true);
    expect(ssl.checkServerIdentity).toBeUndefined();
  });

  it.each(["disable", "allow", "prefer", "require", "verify-ca"] as const)(
    "rejects sslrootcert=system combined with the weaker sslmode=%s",
    (sslMode) => {
      // libpq rejects this combination with "weak sslmode disallowed with
      // system CA" instead of silently changing the verification behavior.
      const readFile = createReadFileMock({});

      expect(() =>
        createPostgresJSConnectionConfig(
          `postgres://user@db.example.com/mydb?sslmode=${sslMode}&sslrootcert=system`,
          { readFile },
        ),
      ).toThrowError(
        new RegExp(
          `Weak "sslmode" connection parameter value "${sslMode}" is disallowed with "sslrootcert=system"`,
        ),
      );
      expect(readFile).not.toHaveBeenCalled();
    },
  );

  it.each(["allow", "prefer"] as const)(
    "rejects sslmode=%s combined with client-side ssl file parameters",
    (sslMode) => {
      // postgres.js cannot negotiate libpq's plaintext fallback while using
      // custom TLS options, so the helper refuses to silently force TLS on.
      const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

      expect(() =>
        createPostgresJSConnectionConfig(
          `postgres://user@db.example.com/mydb?sslmode=${sslMode}&sslrootcert=/certs/ca.pem`,
          { readFile },
        ),
      ).toThrowError(
        new RegExp(
          `The "sslmode" connection parameter value "${sslMode}" cannot be combined with the client-side SSL file parameters`,
        ),
      );
      expect(readFile).not.toHaveBeenCalled();
    },
  );

  it("throws a descriptive error for unrecognized sslmode values", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    expect(() =>
      createPostgresJSConnectionConfig(
        "postgres://user@db.example.com/mydb?sslmode=verify-fulll&sslrootcert=/certs/ca.pem",
        { readFile },
      ),
    ).toThrowError(
      /Unsupported "sslmode" connection parameter value "verify-fulll"\. Expected one of: disable, allow, prefer, require, verify-ca, verify-full\./,
    );
    expect(readFile).not.toHaveBeenCalled();
  });

  it("disables ssl entirely for sslmode=disable even when file parameters are present", () => {
    const readFile = createReadFileMock({});

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=disable&sslrootcert=/certs/ca.pem",
      { readFile },
    );

    expect(config.connectionString).toBe("postgres://user@db.example.com/mydb");
    expect(config.options.ssl).toBe(false);
    expect(readFile).not.toHaveBeenCalled();
  });

  it("uses the last occurrence when an ssl parameter is repeated", () => {
    const readFile = createReadFileMock({
      "/certs/first.pem": "FIRST-PEM",
      "/certs/second.pem": "SECOND-PEM",
    });

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslrootcert=/certs/first.pem&sslrootcert=/certs/second.pem",
      { readFile },
    );

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.ca).toBe("SECOND-PEM");
  });

  it("throws a descriptive error when an ssl file cannot be read", () => {
    const readFile = createReadFileMock({});

    expect(() =>
      createPostgresJSConnectionConfig(
        "postgres://user@db.example.com/mydb?sslrootcert=/certs/missing.pem",
        { readFile },
      ),
    ).toThrowError(
      /Failed to read the file referenced by the "sslrootcert" connection parameter \("\/certs\/missing\.pem"\)/,
    );
  });

  it("reads ssl files from disk by default", () => {
    const config = createPostgresJSConnectionConfig(
      `postgres://user@db.example.com/mydb?sslrootcert=${encodeURIComponent(
        fileURLToPath(import.meta.url),
      )}`,
    );

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.ca).toContain("createPostgresJSConnectionConfig");
  });
});

/**
 * Builds a real postgres.js client from a translated config and returns the
 * options it resolved. `connection` holds the parameters postgres.js sends to
 * the server in its startup packet; `ssl` is the TLS mode it will use.
 */
function resolvePostgresJSOptions(config: {
  connectionString: string;
  options: object;
}) {
  const client = postgres(config.connectionString, config.options);

  return client.options as unknown as {
    connection: Record<string, unknown>;
    ssl: unknown;
  };
}

describe("createPostgresJSConnectionConfig with uselibpqcompat", () => {
  it("reproduces postgres.js forwarding uselibpqcompat to the server without translation", () => {
    // Root cause of PRS-1468: the server rejects the connection with
    // `unrecognized configuration parameter "uselibpqcompat"`.
    const client = postgres(
      "postgres://user@db.example.com:5432/mydb?uselibpqcompat=true",
    );

    expect(
      (client.options as { connection: Record<string, unknown> }).connection
        .uselibpqcompat,
    ).toBe("true");
  });

  it("does not send uselibpqcompat=true to the server", () => {
    const config = createPostgresJSConnectionConfig(
      "postgres://user:pass@db.example.com:5432/mydb?uselibpqcompat=true",
      { readFile: createReadFileMock({}) },
    );

    expect(config.connectionString).toBe(
      "postgres://user:pass@db.example.com:5432/mydb",
    );
    expect(config.options).toEqual({});
    expect(
      resolvePostgresJSOptions(config).connection.uselibpqcompat,
    ).toBeUndefined();
  });

  it("keeps sslmode=require as encrypt-only (libpq semantics) with uselibpqcompat=true", () => {
    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=require&uselibpqcompat=true",
      { readFile: createReadFileMock({}) },
    );

    expect(config.connectionString).toBe(
      "postgres://user@db.example.com/mydb?sslmode=require",
    );

    const resolved = resolvePostgresJSOptions(config);

    // postgres.js encrypts without verifying the certificate only for
    // "require", "prefer" and "allow"; libpq gives sslmode=require the same
    // meaning, which is what uselibpqcompat=true asks for.
    expect(resolved.ssl).toBe("require");
    expect(resolved.connection.uselibpqcompat).toBeUndefined();
  });

  it("keeps full verification for sslmode=verify-full with sslrootcert and uselibpqcompat=true", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=verify-full&sslrootcert=/certs/ca.pem&uselibpqcompat=true",
      { readFile },
    );

    expect(config.connectionString).toBe("postgres://user@db.example.com/mydb");

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.ca).toBe("CA-PEM");
    expect(ssl.rejectUnauthorized).toBe(true);
    // No host name override: the host name is still checked.
    expect(ssl.checkServerIdentity).toBeUndefined();
    expect(
      resolvePostgresJSOptions(config).connection.uselibpqcompat,
    ).toBeUndefined();
  });

  it("upgrades sslmode=require to verify-ca when sslrootcert is given with uselibpqcompat=true", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?uselibpqcompat=true&sslmode=require&sslrootcert=/certs/ca.pem",
      { readFile },
    );

    expect(config.connectionString).toBe("postgres://user@db.example.com/mydb");

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.ca).toBe("CA-PEM");
    expect(ssl.rejectUnauthorized).toBe(true);
    expect(ssl.checkServerIdentity?.()).toBeUndefined();
  });

  it.each(["true"])(
    "gives every sslmode the same TLS behavior with uselibpqcompat=%s as without it",
    (value) => {
      for (const sslmode of [
        "disable",
        "allow",
        "prefer",
        "require",
        "verify-ca",
        "verify-full",
      ]) {
        const readFile = createReadFileMock({});
        const without = createPostgresJSConnectionConfig(
          `postgres://user@db.example.com/mydb?sslmode=${sslmode}`,
          { readFile },
        );
        const withCompat = createPostgresJSConnectionConfig(
          `postgres://user@db.example.com/mydb?sslmode=${sslmode}&uselibpqcompat=${value}`,
          { readFile },
        );

        expect(withCompat.connectionString).toBe(without.connectionString);
        expect(withCompat.options).toEqual(without.options);

        const resolved = resolvePostgresJSOptions(withCompat);

        expect(resolved.ssl).toEqual(resolvePostgresJSOptions(without).ssl);
        expect(resolved.connection.uselibpqcompat).toBeUndefined();
      }
    },
  );

  it("removes every occurrence, including repeated, empty, bare and percent-encoded ones", () => {
    const readFile = createReadFileMock({});

    for (const query of [
      "uselibpqcompat=true&uselibpqcompat=false",
      "uselibpqcompat=",
      "uselibpqcompat",
      "uselibpq%63ompat=true",
      `uselibpqcompat=${"x".repeat(100_000)}`,
    ]) {
      const config = createPostgresJSConnectionConfig(
        `postgres://user@db.example.com/mydb?${query}`,
        { readFile },
      );

      expect(config.connectionString).toBe(
        "postgres://user@db.example.com/mydb",
      );
      expect(
        resolvePostgresJSOptions(config).connection.uselibpqcompat,
      ).toBeUndefined();
    }
  });

  it("still sends real server settings to the server", () => {
    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?application_name=studio&uselibpqcompat=true&options=-c%20search_path%3Dapp&statement_timeout=5000",
      { readFile: createReadFileMock({}) },
    );

    const { connection } = resolvePostgresJSOptions(config);

    expect(connection).toMatchObject({
      application_name: "studio",
      options: "-c search_path=app",
      statement_timeout: "5000",
    });
    expect(connection.uselibpqcompat).toBeUndefined();
  });

  it("never puts the connection string or its password in an error", () => {
    let message = "";

    try {
      createPostgresJSConnectionConfig(
        "postgres://user:hunter2-secret@db.example.com/mydb?sslmode=verify-fulll&sslrootcert=/certs/ca.pem&uselibpqcompat=true",
        { readFile: createReadFileMock({ "/certs/ca.pem": "CA-PEM" }) },
      );
    } catch (error: unknown) {
      message = (error as Error).message;
    }

    expect(message).toContain('"sslmode"');
    expect(message).not.toMatch(/hunter2-secret|db\.example\.com/);
  });
});

describe("createPostgresJSConnectionConfig with client certificates", () => {
  it("verify-ca with a client certificate and no root certificate verifies the server certificate", () => {
    const readFile = createReadFileMock({
      "/certs/client-cert.pem": "CERT-PEM",
      "/certs/client-key.pem": "KEY-PEM",
    });

    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=verify-ca&sslcert=/certs/client-cert.pem&sslkey=/certs/client-key.pem",
      { readFile },
    );

    const ssl = config.options.ssl as TlsSslOptions;

    expect(ssl.ca).toBeUndefined();
    expect(ssl.rejectUnauthorized).toBe(true);
    expect(ssl.checkServerIdentity).toBeUndefined();
  });
});

describe("createPostgresJSConnectionConfig with uselibpqcompat set to anything but true", () => {
  // node-postgres reads sslmode=prefer, require, verify-ca (and allow) as
  // verify-full unless uselibpqcompat is exactly "true".
  it.each(["false", "", "1", "TRUE"])(
    "verifies the certificate and host name for sslmode=require&uselibpqcompat=%s",
    (value) => {
      const config = createPostgresJSConnectionConfig(
        `postgres://user@db.example.com/mydb?sslmode=require&uselibpqcompat=${value}`,
        { readFile: createReadFileMock({}) },
      );

      expect(config.connectionString).toBe(
        "postgres://user@db.example.com/mydb?sslmode=verify-full",
      );

      const resolved = resolvePostgresJSOptions(config);

      expect(resolved.ssl).toBe("verify-full");
      expect(resolved.connection.uselibpqcompat).toBeUndefined();
    },
  );

  it("treats every mode but disable and verify-full as verify-full with uselibpqcompat=false", () => {
    const readFile = createReadFileMock({});

    for (const [sslmode, expected] of [
      ["allow", "verify-full"],
      ["prefer", "verify-full"],
      ["require", "verify-full"],
      ["verify-ca", "verify-full"],
      ["verify-full", "verify-full"],
      ["disable", false],
    ] as const) {
      const config = createPostgresJSConnectionConfig(
        `postgres://user@db.example.com/mydb?sslmode=${sslmode}&uselibpqcompat=false`,
        { readFile },
      );

      expect(resolvePostgresJSOptions(config).ssl).toBe(expected);
    }
  });

  it("uses the last uselibpqcompat value, as node-postgres does", () => {
    const readFile = createReadFileMock({});

    const lastTrue = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=require&uselibpqcompat=false&uselibpqcompat=true",
      { readFile },
    );
    const lastFalse = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=require&uselibpqcompat=true&uselibpqcompat=false",
      { readFile },
    );

    expect(resolvePostgresJSOptions(lastTrue).ssl).toBe("require");
    expect(resolvePostgresJSOptions(lastFalse).ssl).toBe("verify-full");
  });

  it("verifies against sslrootcert including the host name for sslmode=require&uselibpqcompat=false", () => {
    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=require&sslrootcert=/certs/ca.pem&uselibpqcompat=false",
      { readFile: createReadFileMock({ "/certs/ca.pem": "CA-PEM" }) },
    );

    const ssl = config.options.ssl as TlsSslOptions;

    expect(config.connectionString).toBe("postgres://user@db.example.com/mydb");
    expect(ssl.ca).toBe("CA-PEM");
    expect(ssl.rejectUnauthorized).toBe(true);
    expect(ssl.checkServerIdentity).toBeUndefined();
  });

  it("does not turn TLS on when there is no sslmode", () => {
    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?uselibpqcompat=false",
      { readFile: createReadFileMock({}) },
    );

    expect(config.connectionString).toBe("postgres://user@db.example.com/mydb");
    expect(resolvePostgresJSOptions(config).ssl).toBe(false);
  });
});

describe("createPostgresJSConnectionConfig with SSL files, no sslmode and uselibpqcompat set to anything but true", () => {
  // node-postgres turns any SSL file parameter into TLS options with full
  // verification unless uselibpqcompat is exactly "true".
  it.each([
    "sslrootcert=/certs/ca.pem",
    "sslcert=/certs/client-cert.pem&sslkey=/certs/client-key.pem",
    "sslrootcert=/certs/ca.pem&sslcert=/certs/client-cert.pem&sslkey=/certs/client-key.pem",
  ])("verifies the certificate and host name for %s", (files) => {
    const readFile = createReadFileMock({
      "/certs/ca.pem": "CA-PEM",
      "/certs/client-cert.pem": "CERT-PEM",
      "/certs/client-key.pem": "KEY-PEM",
    });

    for (const value of ["false", "", "1"]) {
      const config = createPostgresJSConnectionConfig(
        `postgres://user@db.example.com/mydb?${files}&uselibpqcompat=${value}`,
        { readFile },
      );
      const ssl = config.options.ssl as TlsSslOptions;

      expect(config.connectionString).toBe(
        "postgres://user@db.example.com/mydb",
      );
      expect(ssl.rejectUnauthorized).toBe(true);
      expect(ssl.checkServerIdentity).toBeUndefined();
    }
  });

  it("keeps the libpq meaning for SSL files without sslmode when uselibpqcompat=true", () => {
    const readFile = createReadFileMock({
      "/certs/client-cert.pem": "CERT-PEM",
      "/certs/client-key.pem": "KEY-PEM",
    });

    const withCompat = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslcert=/certs/client-cert.pem&sslkey=/certs/client-key.pem&uselibpqcompat=true",
      { readFile },
    );
    const without = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslcert=/certs/client-cert.pem&sslkey=/certs/client-key.pem",
      { readFile },
    );

    expect(withCompat).toEqual(without);
  });
});

describe("createPostgresJSConnectionConfig URL parsing", () => {
  // Match postgres.js, which parses connection strings with `new URL`.
  it("refuses SSL settings written after #, where postgres.js doesn't read them", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    for (const url of [
      "postgres://user:hunter2-secret@db.example.com/mydb?application_name=app#1&sslmode=verify-full&sslrootcert=/certs/ca.pem",
      "postgres://user:hunter2-secret@db.example.com/mydb#x?sslmode=verify-full&sslrootcert=/certs/ca.pem",
      "postgres://user:hunter2-secret@db.example.com/mydb?sslcert=/certs/c#x&sslrootcert=/certs/ca.pem",
      "postgres://user:hunter2-secret@db.example.com/mydb?sslmode=verify-full&uselibpqcompat=true#&sslmode=require",
      "postgres://user:hunter2-secret@db.example.com/mydb?sslmode=require#&uselibpqcompat=false",
      "postgres://user:hunter2-secret@db.example.com/mydb#ssl=require",
    ]) {
      let message = "";

      try {
        createPostgresJSConnectionConfig(url, { readFile });
      } catch (error) {
        message = (error as Error).message;
      }

      expect(message).toMatch(/comes after "#"/);
      expect(message).not.toContain("hunter2-secret");
    }
  });

  it("ignores a fragment without connection settings, as postgres.js does", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });
    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?sslmode=verify-full&sslrootcert=/certs/ca.pem#section-2",
      { readFile },
    );

    expect(config.connectionString).toBe(
      "postgres://user@db.example.com/mydb#section-2",
    );
    expect(
      (config.options.ssl as TlsSslOptions).checkServerIdentity,
    ).toBeUndefined();
  });

  it("reads parameter values the way postgres.js does", () => {
    const config = createPostgresJSConnectionConfig(
      "postgres://user@db.example.com/mydb?uselibpqcompat=true&application_name=a#frag",
      { readFile: createReadFileMock({}) },
    );

    const resolved = resolvePostgresJSOptions(config);

    expect(resolved.connection.application_name).toBe("a");
    expect(resolved.connection.uselibpqcompat).toBeUndefined();
  });

  it("reads tabs, newlines and surrounding whitespace the way postgres.js does", () => {
    const readFile = createReadFileMock({});

    for (const url of [
      "postgres://user@db.example.com/mydb?sslmode=require&uselibpqcompat=true\n",
      "postgres://user@db.example.com/mydb?sslmode=require&uselibpqcompat=tr\tue",
      "postgres://user@db.example.com/mydb?sslmode=require&uselibpq\r\ncompat=true",
      "  postgres://user@db.example.com/mydb?sslmode=require&uselibpqcompat=true \t",
    ]) {
      const resolved = resolvePostgresJSOptions(
        createPostgresJSConnectionConfig(url, { readFile }),
      );

      expect(resolved.ssl).toBe("require");
      expect(resolved.connection.uselibpqcompat).toBeUndefined();
    }
  });

  it("reads SSL file parameters with tabs, newlines and surrounding whitespace the way postgres.js does", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    for (const url of [
      "postgres://user@db.example.com/mydb?sslmode=verify-full&sslrootcert=/certs/ca.pem  ",
      "postgres://user@db.example.com/mydb?sslmode=verify-full&sslroot\tcert=/certs/ca.pem",
      "postgres://user@db.example.com/mydb?ssl\r\nmode=verify-full&sslrootcert=/certs/ca.pem",
    ]) {
      const config = createPostgresJSConnectionConfig(url, { readFile });
      const ssl = config.options.ssl as TlsSslOptions;

      expect(config.connectionString).toBe(
        "postgres://user@db.example.com/mydb",
      );
      expect(ssl.ca).toBe("CA-PEM");
      expect(ssl.rejectUnauthorized).toBe(true);
      expect(ssl.checkServerIdentity).toBeUndefined();
    }
  });

  it("keeps the database name when a space comes before the removed query", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    for (const query of ["uselibpqcompat=true", "sslrootcert=/certs/ca.pem"]) {
      const url = `postgres://user@db.example.com/mydb ?${query}`;
      const expected = postgres(url).options.database;
      const resolved = postgres(
        createPostgresJSConnectionConfig(url, { readFile }).connectionString,
      ).options;

      expect(expected).toBe("mydb%20");
      expect(resolved.database).toBe(expected);
    }
  });

  it("handles a connection string with many repeated parameters quickly", () => {
    const readFile = createReadFileMock({ "/certs/ca.pem": "CA-PEM" });

    for (const repeated of [
      "uselibpqcompat=true&",
      "sslrootcert=/certs/ca.pem&",
      "sslmode=require&uselibpqcompat=false&",
    ]) {
      const url = `postgres://user@db.example.com/mydb?${repeated.repeat(200_000)}`;
      const start = performance.now();

      createPostgresJSConnectionConfig(url, { readFile });

      expect(performance.now() - start).toBeLessThan(1000);
    }
  });

  it("returns a connection string unchanged when postgres.js reads no query from it", () => {
    const url = "postgres://user@db.example.com/mydb#x?application_name=b";
    const readFile = createReadFileMock({});
    const config = createPostgresJSConnectionConfig(url, { readFile });

    expect(config).toEqual({ connectionString: url, options: {} });
    expect(readFile).not.toHaveBeenCalled();
  });
});
