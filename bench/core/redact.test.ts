import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  assertNoKnownSecrets,
  getConnectionSecrets,
  redactDeep,
  REDACTED,
  redactSecrets,
} from "./redact";
import { SAMPLE_CREDENTIALS } from "./sample-credentials";

// Only the variables a test sets, not this machine's.
beforeEach(() => {
  for (const name of Object.keys(process.env)) vi.stubEnv(name, undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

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
    expect(redactSecrets("password=ab&cd-known", ["ab&cd-known"])).toBe(
      `password=${REDACTED}`,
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

describe("common credential formats", () => {
  it.each(Object.entries(SAMPLE_CREDENTIALS))("removes %s", (_, value) => {
    expect(redactSecrets(`request with ${value} failed`)).toBe(
      `request with ${REDACTED} failed`,
    );
    expect(redactSecrets(`https://example.com/?q=${value}&page=2`)).toBe(
      `https://example.com/?q=${REDACTED}&page=2`,
    );
    for (const before of ["\n", "\u001b[31m", "%3d"]) {
      const error = `failed ${before}${value}`;

      expect(redactSecrets(error)).toBe(`failed ${before}${REDACTED}`);
      expect(redactSecrets(JSON.stringify({ error }))).toBe(
        JSON.stringify({ error: `failed ${before}${REDACTED}` }),
      );
    }
    expect(redactDeep({ labels: [value] })).toEqual({ labels: [REDACTED] });
    expect(() => assertNoKnownSecrets(`{"${value}": 1}`, [])).toThrow(
      /still contains a credential/,
    );
  });

  it.each([
    "task_test_20261215T213014Z",
    "risk_live_subscriptions",
    "highs_and_lows_per_minute_and_hour",
    "region ASIA, nation CHINA",
    "nginxapp-1-deployment-abc",
    "github_pat_ and eyJ are prefixes",
  ])("leaves ordinary text alone: %s", (text) => {
    expect(redactSecrets(text)).toBe(text);
    expect(() => assertNoKnownSecrets(text, [])).not.toThrow();
  });

  it.each(["eyJ", "eyJ-", "eyJ.", "ghs_1", "sk_live_", "xoxb-"])(
    "takes linear time on a long run of %s",
    (part) => {
      const text = part.repeat(100_000);
      const started = performance.now();

      redactSecrets(text);
      expect(performance.now() - started).toBeLessThan(1_000);
    },
  );
});

describe("environment variables", () => {
  // As short as a value that is replaced can be.
  const value = "abc123-value";

  it.each([
    "SERVICE_TOKEN",
    "CLIENT_SECRET",
    "PGPASSWORD",
    "DB_PWD",
    "SERVICE_API_KEY",
    "service_access_key",
  ])("removes the value of %s", (name) => {
    vi.stubEnv(name, ` ${value}\n`);

    expect(redactSecrets(`rejected '${value}'`)).toBe(`rejected '${REDACTED}'`);
    expect(redactDeep({ labels: [value] })).toEqual({ labels: [REDACTED] });
    expect(() => assertNoKnownSecrets(`{"${value}": 1}`, [])).toThrow(
      /still contains a credential/,
    );
  });

  it.each([
    ["PWD", "/home/ann/studio"],
    ["OLDPWD", "/home/ann/studio"],
    ["SERVICE_TOKEN_NAME", "main-token-name"],
    ["SERVICE_TOKEN", "postgres-17"],
    ["SERVICE_TOKEN", ""],
  ])("leaves text that matches %s=%s alone", (name, ordinary) => {
    vi.stubEnv(name, ordinary);
    const text = `{"${ordinary}": "opened ${ordinary}"}`;

    expect(redactSecrets(text)).toBe(text);
    expect(() => assertNoKnownSecrets(text, [])).not.toThrow();
  });

  it("removes all of the longest value when one contains another", () => {
    vi.stubEnv("A_TOKEN", value);
    vi.stubEnv("B_TOKEN", `${value}-and-more`);

    expect(redactSecrets(`rejected ${value}-and-more`)).toBe(
      `rejected ${REDACTED}`,
    );
    expect(
      redactSecrets(`rejected ${value}-and-more`, [value.slice(0, 6)]),
    ).toBe(`rejected ${REDACTED}`);
  });

  it.each([
    ["a bearer token that starts with it", value, `Bearer ${value}.hidden==`],
    ["what follows it as a name", "github_token", "github_token=hidden-value"],
    [
      "a JSON field it names",
      "dev_db_password",
      '{"dev_db_password": "hidden"}',
    ],
    ["a longer header", "Bearer abcdefgh", "Bearer abcdefgh.hidden"],
    ["a value with separators", "a|b&c,d'hidden", "password=a|b&c,d'hidden"],
    ["a bearer token with a bar", "12|hidden-value", "Bearer 12|hidden-value"],
    ["what follows it", "ab,cdefghijk", "TOKEN: ab,cdefghijk.Bearer hidden"],
    [
      "a URL, also right after other text",
      "https://u:p@example.com/hidden",
      "https://u:p@example.com/hidden 1.https://u:p@example.com/hidden",
    ],
    [
      "a URL's password with separators",
      "a!b@c#d-hidden",
      "postgres://ann:a!b@c#d-hidden@db.example.com/app",
    ],
    ["settings", "user=hidden@db password=a", "user=hidden@db password=a"],
    [
      "a value with a quote",
      "a'@b&c-hidden",
      "(token = 'a'@b&c-hidden'::text)",
    ],
    ["it from single quotes", "a'b&c-hidden", "(token = 'a'b&c-hidden'::text)"],
    ["it from double quotes", 'a"b&c-hidden', 'token: "a"b&c-hidden"'],
    ["its percent-encoded form", "abc+hidden/value", "q=abc%2Bhidden%2Fvalue"],
  ])("removes %s", (_, secret, text) => {
    vi.stubEnv("SERVICE_TOKEN", secret);

    expect(redactSecrets(text)).not.toContain("hidden");
  });
});

describe("redacting twice", () => {
  it.each([
    "rejected Bearer dG9rZW4tdmFsdWU=.",
    "rejected Bearer abc123/long/value.more=.",
    "postgres://ann:abc123/long/value@db.example.com/app",
    `postgres://ann:${SAMPLE_CREDENTIALS["a Slack cookie"]}@db.example.com/app`,
    "token: abc123/long/value, password=abc123/long/value;x",
    '{"token": "abc123/long/value", "note": "abc123/long/value"}',
    "Filter: (password = 'abc123'::text)",
    'invalid option (token="abc123").',
    "invalid token='pwd: \\'::text",
  ])("changes nothing more in %s", (text) => {
    vi.stubEnv("SERVICE_TOKEN", "abc123/long/value");
    const once = redactSecrets(text);

    expect(once).not.toMatch(/abc123|dG9r|xoxd/);
    expect(redactSecrets(once)).toBe(once);
  });
});

describe("real results files", () => {
  it.each([
    ["bench:data", "../baselines/data.json"],
    ["bench:ui", "./fixtures/ui-results.json"],
  ])("leaves a file %s wrote unchanged", (_, file) => {
    const json = readFileSync(new URL(file, import.meta.url), "utf8");
    const results: unknown = JSON.parse(json);

    expect(redactDeep(results)).toEqual(results);
    expect(redactSecrets(json)).toBe(json);
    expect(() => assertNoKnownSecrets(json, [])).not.toThrow();
  });
});
