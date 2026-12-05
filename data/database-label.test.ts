import { describe, expect, it } from "vitest";

import { formatDatabaseLabel } from "./database-label";

const SECRETS = ["s3cr3t", "api_key", "sk_live_123", "postgres:", "admin"];

function expectNoSecrets(label: string | null) {
  for (const secret of SECRETS) {
    expect(label ?? "").not.toContain(secret);
  }
}

describe("formatDatabaseLabel", () => {
  it.each([
    [
      "postgresql://admin:s3cr3t@db.example.com:5432/app?sslmode=require&api_key=sk_live_123",
      "db.example.com:5432/app",
    ],
    [
      "postgres://admin:s3cr3t@localhost:51214/template1?sslmode=disable",
      "localhost:51214/template1",
    ],
    [
      "mysql://admin:s3cr3t@mysql.internal:3306/shop",
      "mysql.internal:3306/shop",
    ],
    [
      "prisma+postgres://accelerate.prisma-data.net/?api_key=sk_live_123",
      "accelerate.prisma-data.net",
    ],
    ["postgres://admin:s3cr3t@[::1]:5432/app", "[::1]:5432/app"],
    ["file:./prisma/dev.db", "dev.db"],
    ["file:/Users/admin/projects/app/dev.db?connection_limit=1", "dev.db"],
    ["postgres://admin:s3cr3t@db.example.com/my%20db", "db.example.com/my db"],
  ])("reduces %s to %s", (input, expected) => {
    const label = formatDatabaseLabel(input);

    expect(label).toBe(expected);
    expectNoSecrets(label);
  });

  it("keeps plain-text labels from the host as they are", () => {
    expect(formatDatabaseLabel("Acme / production")).toBe("Acme / production");
    expect(formatDatabaseLabel("  adonis-deal-calculator  /  main ")).toBe(
      "adonis-deal-calculator / main",
    );
  });

  it("drops plain-text words that hold credentials, and query strings", () => {
    expect(
      formatDatabaseLabel(
        "Staging admin:s3cr3t@db.example.com:5432/app?api_key=sk_live_123",
      ),
    ).toBe("Staging");
    expect(formatDatabaseLabel("db.example.com/app?api_key=sk_live_123")).toBe(
      "db.example.com/app",
    );
    // A user name alone is not a secret.
    expect(formatDatabaseLabel("admin@prod")).toBe("admin@prod");
  });

  it("formats clean URLs embedded in a longer label", () => {
    const label = formatDatabaseLabel(
      "Staging (postgresql://admin:s3cr3t@staging.example.com/app?api_key=sk_live_123)",
    );

    expect(label).toBe("Staging (staging.example.com/app)");
    expectNoSecrets(label);
  });

  it.each([
    // Malformed: the parser rejects it, or an `@` follows the credentials.
    ["postgres://u:pa/ss@host/db", null],
    ["postgres://u:pa ss@host/db", null],
    ["postgres://u:1234/pa@host/db", null],
    ["postgres://u:p@ss/pa[ss@host/db", null],
    ["postgres://u:1?ss@host/db", null],
    ["postgres://u:1#ss@host/db", null],
    ["Staging (postgres://u:pa ss@host/db)", "Staging"],
    ["Staging (postgres://u:p@ss/pa[ss@host/db)", "Staging"],
    [
      "Prod: postgres://admin:s3 cr3t@db.example.com:5432/app?api_key=sk_live_123 and more",
      "Prod",
    ],
    // Ambiguous with the above, so dropped too; Studio then shows the name
    // the database reports.
    ["mysql://u:s3cr3t@host:3306/keyspace@primary", null],
    ["postgres://host/team@corp", null],
  ])(
    "drops a URL it can't read unambiguously, and anything after it: %s",
    (input, expected) => {
      expect(formatDatabaseLabel(input)).toBe(expected);
    },
  );

  it("keeps a password with `@` that the URL parser separates cleanly", () => {
    expect(formatDatabaseLabel("postgres://u:p@ss@host/db")).toBe("host/db");
    expect(
      formatDatabaseLabel("postgres://admin:1234@db.example.com/app"),
    ).toBe("db.example.com/app");
  });

  describe("never shows any part of a password", () => {
    const user = "Usr1";
    // Each fragment is unique, so finding one in a label means a leak.
    const fragments = ["Zq9", "Xw7", "Kp2", "Lm4", "Nb6", "Hj5", "Vc3", "Rt8"];
    const separators = ["@", "/", "?", "#", "[", "]", ":", " ", "'", '"', ")"];
    const passwords = [
      ...separators.map((separator) => fragments.slice(0, 3).join(separator)),
      `1234/${fragments[0]}@${fragments[1]}`,
      `1234?${fragments[0]}@${fragments[1]}`,
      `1234#${fragments[0]}`,
      `1234 ${fragments[0]}`,
      fragments.join("@/ ?#[]:"),
    ];
    const templates = [
      (url: string) => url,
      (url: string) => `Staging (${url})`,
      (url: string) => `Prod: ${url} and more`,
      (url: string) => `${url} owner admin@example.com`,
    ];
    const cases = passwords.flatMap((password) =>
      templates.map((template) =>
        template(`postgres://${user}:${password}@db.example.com:5432/app`),
      ),
    );

    it.each(cases)("%s", (input) => {
      const label = formatDatabaseLabel(input) ?? "";

      for (const secret of [user, ...fragments, "1234"]) {
        expect(label).not.toContain(secret);
      }
    });
  });

  it("is idempotent", () => {
    const inputs = [
      "postgresql://admin:s3cr3t@db.example.com:5432/app?api_key=sk_live_123",
      "Acme / production",
      "file:./dev.db",
    ];

    for (const input of inputs) {
      const once = formatDatabaseLabel(input);

      expect(formatDatabaseLabel(once)).toBe(once);
    }
  });

  it("changes when the database URL changes", () => {
    expect(
      formatDatabaseLabel("postgres://u:p@localhost:5432/app_dev"),
    ).not.toBe(formatDatabaseLabel("postgres://u:p@prod.example.com:5432/app"));
  });

  describe("labels that are not URLs", () => {
    it.each([
      ["Host=db;Username=admin;Password=s3cr3t", "db"],
      [
        "Host=db.internal;Port=5432;Database=app;Username=admin;Password=s3cr3t",
        "db.internal:5432/app",
      ],
      [
        "Server=tcp:sql.example.com,1433;Initial Catalog=app;User ID=admin;Password=s3cr3t;Encrypt=True",
        "sql.example.com:1433/app",
      ],
      [
        "Data Source=sql.example.com;Initial Catalog=app;User Id=admin;PWD=s3cr3t",
        "sql.example.com/app",
      ],
      ['Server=db;Password="s3;cr3t";Database=app', "db/app"],
      [
        "host=db.internal port=5432 dbname=app user=admin password=s3cr3t",
        "db.internal:5432/app",
      ],
      [
        "host=db.internal dbname=app password='s3 cr3t' user=admin",
        "db.internal/app",
      ],
    ])("reduces the connection string %s to %s", (input, expected) => {
      const label = formatDatabaseLabel(input);

      expect(label).toBe(expected);
      expectNoSecrets(label);
    });

    it.each([
      ["db:5432/app user=admin password=s3cr3t", "db:5432/app"],
      ["Staging PassWord=s3cr3t", "Staging"],
      ["Staging (PASSWORD: s3cr3t)", "Staging"],
      ["Staging pwd = s3cr3t", "Staging"],
      ["Prod secret=s3cr3t", "Prod"],
      ["Prod client_secret=s3cr3t", "Prod"],
      ["Prod token=s3cr3t", "Prod"],
      ["Prod access_token=s3cr3t", "Prod"],
      ["Prod api_key=sk_live_123", "Prod"],
      ["Prod apikey=sk_live_123", "Prod"],
      ["Prod x-api-key: sk_live_123", "Prod"],
      ["Prod username=admin", "Prod"],
      ["Prod; user=admin; region=eu", "Prod"],
    ])("drops %s from the first secret on, giving %s", (input, expected) => {
      const label = formatDatabaseLabel(input);

      expect(label).toBe(expected);
      expectNoSecrets(label);
    });

    it.each([
      ["Prod pass=abc", "Prod"],
      ["Prod pw=abc", "Prod"],
      ["Prod PWD: abc", "Prod"],
      ["Prod accesskey=AKIA123", "Prod"],
      ["Prod access_key=AKIA123", "Prod"],
      ["Prod aws-secret-access-key=abc", "Prod"],
      ["Prod auth=abc", "Prod"],
      ["Prod auth_token=abc", "Prod"],
      ["Prod authorization=abc", "Prod"],
      ["Prod credentials=abc", "Prod"],
      ["Prod credential: abc", "Prod"],
      ["prod (key: abc)", "prod"],
      ["Prod private_key=abc", "Prod"],
      ["Prod Bearer abc123def", "Prod"],
      ["Prod bearer abc123def", "Prod"],
      ["Prod (Authorization: Bearer abc123def)", "Prod"],
    ])("drops %s from the secret on, giving %s", (input, expected) => {
      const label = formatDatabaseLabel(input);

      expect(label).toBe(expected);
      expect(label).not.toMatch(/abc|AKIA/);
    });

    it.each([
      "Keystone prod",
      "Authors DB",
      "Bypass replica",
      "Passport service",
      "Tokyo prod",
      "Bearer Analytics",
      // Words that merely end in or contain a secret word, before `=`/`:`.
      "Turkey: eu-west",
      "Bypass: replica",
      "OAuth: SSO",
      "Authors: Ann",
      "Keystone=prod",
      "Monkey=test",
    ])("keeps %s, which holds no secret", (input) => {
      expect(formatDatabaseLabel(input)).toBe(input);
    });

    it.each([
      "Password=s3cr3t",
      "password=s3cr3t;user=admin",
      "Username=admin;Password=s3cr3t",
      "  PWD = s3cr3t ",
      "token=s3cr3t",
      "user=admin password='s3 cr3t'",
    ])("returns null when nothing readable is left (%s)", (input) => {
      expect(formatDatabaseLabel(input)).toBeNull();
    });

    it("cuts a generic secret key even when its value is harmless", () => {
      // The accepted cost of treating `key:` and `auth:` as secrets.
      expect(formatDatabaseLabel("Shard key: region")).toBe("Shard");
    });

    it("keeps key=value labels that hold no connection fields or secrets", () => {
      expect(formatDatabaseLabel("env=prod")).toBe("env=prod");
      expect(formatDatabaseLabel("region=eu-central-1 tier=gold")).toBe(
        "region=eu-central-1 tier=gold",
      );
    });

    it("is idempotent", () => {
      for (const input of [
        "Host=db.internal;Port=5432;Database=app;Password=s3cr3t",
        "host=db.internal dbname=app password=s3cr3t",
        "db:5432/app user=admin password=s3cr3t",
      ]) {
        const once = formatDatabaseLabel(input);

        expect(formatDatabaseLabel(once)).toBe(once);
      }
    });
  });

  describe("hostile input", () => {
    it("drops a label longer than 2,000 characters instead of scanning it", () => {
      expect(formatDatabaseLabel("a".repeat(2000))).toBe("a".repeat(2000));
      expect(formatDatabaseLabel("a".repeat(2001))).toBeNull();
    });

    it.each([
      ["question marks", "?".repeat(100_000)],
      ["colons", ":".repeat(100_000)],
      ["spaces before a semicolon", `a${" ".repeat(100_000)};`],
    ])("returns quickly for 100,000 %s", (_name, input) => {
      const start = performance.now();

      expect(formatDatabaseLabel(input)).toBeNull();
      expect(performance.now() - start).toBeLessThan(200);
    });

    it.each([
      ["question marks", "?".repeat(2000)],
      ["colons", ":".repeat(2000)],
      ["spaces before a semicolon", `a${" ".repeat(1998)};`],
      ["key-like words", "a= ".repeat(666)],
    ])("cleans the longest allowed label of %s quickly", (_name, input) => {
      const start = performance.now();

      formatDatabaseLabel(input);
      expect(performance.now() - start).toBeLessThan(50);
    });
  });

  describe("invisible and look-alike characters", () => {
    it.each([
      ["a zero-width space", "Prod pass\u200Bword=s3cr3t"],
      ["a soft hyphen", "Prod pass\u00ADword=s3cr3t"],
      ["a zero-width joiner", "Prod pass\u200Dword=s3cr3t"],
      [
        "full-width letters",
        "Prod \uFF50\uFF41\uFF53\uFF53\uFF57\uFF4F\uFF52\uFF44=s3cr3t",
      ],
      ["a full-width equals sign", "Prod password\uFF1Ds3cr3t"],
    ])("still finds a secret key hidden with %s", (_name, input) => {
      const label = formatDatabaseLabel(input);

      expect(label).toBe("Prod");
    });

    it("removes direction overrides, so text can't be made to read backwards", () => {
      expect(formatDatabaseLabel("\u202Eved-dorp")).toBe("ved-dorp");
      expect(formatDatabaseLabel("prod\u2066db\u2069")).toBe("proddb");
    });

    it("turns control characters into spaces", () => {
      expect(formatDatabaseLabel("Prod\u0000db")).toBe("Prod db");
    });

    it("keeps letters from other scripts", () => {
      expect(formatDatabaseLabel("מסד נתונים")).toBe("מסד נתונים");
      expect(formatDatabaseLabel("本番 DB")).toBe("本番 DB");
    });
  });

  describe("secrets without a key", () => {
    it.each([
      [
        "a JWT, such as a Prisma API key",
        "Prod eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123",
      ],
      ["a Stripe live key", "Prod sk_live_51HxYzAbCd"],
      ["a Stripe test key", "Prod sk_test_51HxYzAbCd"],
      ["a GitHub token", `Prod ghp_${"a1".repeat(18)}`],
      ["a GitHub fine-grained token", `Prod github_pat_${"A1".repeat(15)}`],
      ["a Slack token", "Prod xoxb-1234567890-abcdefghij"],
      ["an AWS access key ID", "Prod AKIAIOSFODNN7EXAMPLE"],
    ])("cuts at %s", (_name, input) => {
      expect(formatDatabaseLabel(input)).toBe("Prod");
    });

    it.each([
      "Prod eyJ",
      "sk_live dashboard",
      "ghp team",
      "AKIA replica",
      "xoxb channel",
    ])("keeps %s, which is too short to be a token", (input) => {
      expect(formatDatabaseLabel(input)).toBe(input);
    });

    it("is idempotent", () => {
      for (const input of [
        "Prod pass\u200Bword=s3cr3t",
        "\u202Eved-dorp",
        "Prod eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123",
      ]) {
        const once = formatDatabaseLabel(input);

        expect(formatDatabaseLabel(once)).toBe(once);
      }
    });
  });

  it.each([undefined, null, "", "   ", "postgres://admin:s3cr3t@"])(
    "returns null when nothing displayable is left (%s)",
    (input) => {
      expect(formatDatabaseLabel(input)).toBeNull();
    },
  );
});
