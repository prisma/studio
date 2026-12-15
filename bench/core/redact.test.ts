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
