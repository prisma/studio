import { describe, expect, it } from "vitest";

import {
  assertNoKnownSecrets,
  getConnectionSecrets,
  redactDeep,
  REDACTED,
  redactSecrets,
} from "./redact";

describe("redactSecrets", () => {
  it("removes the user and password from connection URLs", () => {
    expect(
      redactSecrets(
        "connect postgres://alice:s3cret@db.example.com:5432/app failed",
      ),
    ).toBe(`connect postgres://${REDACTED}@db.example.com:5432/app failed`);
    expect(redactSecrets("postgresql://token@host/db")).toBe(
      `postgresql://${REDACTED}@host/db`,
    );
  });

  it("removes password, token and key assignments", () => {
    expect(
      redactSecrets("host=db password=hunter2 sslmode=require token: abc.def"),
    ).toBe(`host=db password=${REDACTED} sslmode=require token: ${REDACTED}`);
    expect(redactSecrets("API_KEY='sk-123' and secret=\"x y\"")).toBe(
      `API_KEY=${REDACTED} and secret=${REDACTED}`,
    );
  });

  it("removes JSON password fields and bearer tokens", () => {
    expect(redactSecrets('{"user":"a","password":"p\\"w"}')).toBe(
      `{"user":"a","password":"${REDACTED}"}`,
    );
    expect(redactSecrets("Authorization: Bearer eyJhbGciOi.x-y_z")).toBe(
      `Authorization: Bearer ${REDACTED}`,
    );
  });

  it("removes passwords that contain @ or quotes from connection URLs", () => {
    expect(redactSecrets("postgres://u:p@ss@host/db")).toBe(
      `postgres://${REDACTED}@host/db`,
    );
    expect(redactSecrets("postgres://u:p'ss@host/db")).toBe(
      `postgres://${REDACTED}@host/db`,
    );
  });

  it("removes a quoted assignment value up to its closing quote, past escaped quotes", () => {
    expect(redactSecrets('password="abc\\"def" next')).toBe(
      `password=${REDACTED} next`,
    );
    expect(redactSecrets("token='abc\\'def' next")).toBe(
      `token=${REDACTED} next`,
    );
  });

  it("removes a quoted value that has a backslash before a line break", () => {
    expect(redactSecrets('password="abc\\\ndef" tail')).toBe(
      `password=${REDACTED} tail`,
    );
    expect(redactSecrets("token='abc\\\r\ndef' tail")).toBe(
      `token=${REDACTED} tail`,
    );
    expect(redactSecrets('{"password": "abc\\\ndef", "next": 1}')).toBe(
      `{"password": "${REDACTED}", "next": 1}`,
    );
  });

  it("removes assignments whose name ends in a secret word", () => {
    expect(
      redactSecrets(
        "PGPASSWORD=a1 DB_PASSWORD=b2 POSTGRES_PASSWORD=c3 GITHUB_TOKEN=d4 OPENAI_API_KEY=e5",
      ),
    ).toBe(
      `PGPASSWORD=${REDACTED} DB_PASSWORD=${REDACTED} POSTGRES_PASSWORD=${REDACTED} GITHUB_TOKEN=${REDACTED} OPENAI_API_KEY=${REDACTED}`,
    );
    expect(redactSecrets('{"dbPassword":"a1","accessToken":"b2"}')).toBe(
      `{"dbPassword":"${REDACTED}","accessToken":"${REDACTED}"}`,
    );
  });

  it("stops a URL's user info at a double quote, so the rest of a JSON string stays", () => {
    const json =
      '{"url":"postgres://localhost:5432","owner":"ann@example.com"}';

    expect(redactSecrets(json)).toBe(json);
  });

  it("removes JSON fields whose name has a dash before the secret word", () => {
    expect(redactSecrets('{"db-password":"x1","api-token": "y2"}')).toBe(
      '{"db-password":"[redacted]","api-token": "[redacted]"}',
    );
  });

  it("takes linear time on long runs of characters a URL scheme may contain", () => {
    const text = "a.".repeat(200_000);
    const started = performance.now();

    expect(redactSecrets(text)).toBe(text);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("leaves words that only start with a secret word alone", () => {
    const text = "tokens: 5, secretary: Ann, passwords_checked=3";

    expect(redactSecrets(text)).toBe(text);
  });

  it("removes known secrets wherever they appear", () => {
    expect(redactSecrets("error near Xy7_secret in log", ["Xy7_secret"])).toBe(
      `error near ${REDACTED} in log`,
    );
  });

  it("leaves text without secrets unchanged", () => {
    const text =
      'select "id", "email" from "public"."rows_5m" order by cast("id" as numeric) limit $1';

    expect(redactSecrets(text, ["unrelated"])).toBe(text);
  });
});

describe("redactDeep", () => {
  it("redacts nested strings and replaces secret-named keys", () => {
    const value = {
      label: "PostgreSQL 17 at postgres://u:p@host/db",
      nested: [{ password: "p", note: "ok" }],
      connectionString: "postgres://u:p@host/db",
      count: 3,
    };

    expect(redactDeep(value)).toEqual({
      label: `PostgreSQL 17 at postgres://${REDACTED}@host/db`,
      nested: [{ password: REDACTED, note: "ok" }],
      connectionString: REDACTED,
      count: 3,
    });
  });
});

describe("redactDeep with secret-named keys", () => {
  it("replaces keys whose name ends in a secret word, in any case style", () => {
    expect(
      redactDeep({
        dbPassword: "a",
        db_password: "b",
        accessToken: "c",
        serviceRoleKey: "d",
        "api-key": "e",
        sharedBlocks: 7,
        planNodeTypes: ["Limit"],
        tokens: 2,
      }),
    ).toEqual({
      dbPassword: REDACTED,
      db_password: REDACTED,
      accessToken: REDACTED,
      serviceRoleKey: REDACTED,
      "api-key": REDACTED,
      sharedBlocks: 7,
      planNodeTypes: ["Limit"],
      tokens: 2,
    });
  });
});

describe("assertNoKnownSecrets", () => {
  it("throws when a known secret is still present", () => {
    expect(() => assertNoKnownSecrets("a b c", ["b"])).toThrow(
      /still contains a credential/,
    );
    expect(() => assertNoKnownSecrets("a b c", ["z", ""])).not.toThrow();
  });
});

describe("getConnectionSecrets", () => {
  it("returns the password in both encoded and decoded form", () => {
    expect(getConnectionSecrets("postgres://u:p%40ss@host/db")).toEqual([
      "p@ss",
      "p%40ss",
    ]);
  });

  it("returns nothing for URLs without a password or invalid input", () => {
    expect(getConnectionSecrets("postgres://host/db")).toEqual([]);
    expect(getConnectionSecrets("not a url")).toEqual([]);
  });
});
