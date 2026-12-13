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

  it.each([
    ["jdbc:postgresql://db.example.com:5432/app", "db.example.com:5432/app"],
    [
      "jdbc:postgresql://db.example.com:5432/app?user=admin&password=s3cr3t",
      "db.example.com:5432/app",
    ],
    [
      "JDBC:mysql://admin:s3cr3t@db.example.com:3306/shop",
      "db.example.com:3306/shop",
    ],
    [
      "Staging (jdbc:postgresql://db.example.com/app?password=s3cr3t)",
      "Staging (db.example.com/app)",
    ],
  ])("reads a JDBC URL without its `jdbc:` prefix: %s", (input, expected) => {
    const label = formatDatabaseLabel(input);

    expect(label).toBe(expected);
    expectNoSecrets(label);
  });

  it.each([
    // SQL Server puts `;key=value` properties after the host.
    "sqlserver://db.example.com;databaseName=app;user=sa;password=s3cr3t",
    "sqlserver://db.example.com:1433;databaseName=app;user=sa;password=s3cr3t",
    "jdbc:sqlserver://db.example.com;databaseName=app;user=sa;password=s3cr3t",
    "jdbc:sqlserver://db.example.com:1433;databaseName=app;user=sa;password=s3cr3t",
    // Properties in the host or path of any other URL.
    "postgres://db.example.com/app;password=s3cr3t",
    "postgres://db.example.com/app&password=s3cr3t",
    "postgres://db.example.com&password=s3cr3t/app",
    "foo://db.example.com,password=s3cr3t/app",
    "file:./dev.db;password=s3cr3t",
    // A `/` in the value must not turn its tail into the file name.
    "file:./dev.db;password=Zq9/Xw7",
    "file:/data/dev.db;user=sa;password=Zq9/Xw7/Kp2",
  ])(
    "drops a URL with key=value properties in its host or path: %s",
    (input) => {
      expect(formatDatabaseLabel(input)).toBe(null);
      expect(formatDatabaseLabel(`Prod (${input})`)).toBe("Prod");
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

  describe("default-ignorable characters", () => {
    it.each([
      ["a combining grapheme joiner", "prod pass\u034Fword=s3cr3t"],
      ["a variation selector", "prod pass\uFE0Fword=s3cr3t"],
      ["a Hangul filler", "prod pass\u3164word=s3cr3t"],
      ["a half-width Hangul filler", "prod pass\uFFA0word=s3cr3t"],
      ["a Hangul choseong filler", "prod pass\u115Fword=s3cr3t"],
    ])("still finds a secret key hidden with %s", (_name, input) => {
      expect(formatDatabaseLabel(input)).toBe("prod");
    });
  });

  describe("shows labels without secrets as written", () => {
    it.each([
      ["a family emoji (zero-width joiners)", "👨\u200D👩\u200D👧 prod"],
      ["a heart emoji (variation selector)", "❤\uFE0F prod"],
      ["Persian with a zero-width non-joiner", "می\u200Cخواهم"],
      ["full-width letters", "Ａｃｍｅ Ｐｒｏｄ"],
      ["a ligature and a circled number", "ﬁnance ① db"],
    ])("keeps %s", (_name, input) => {
      expect(formatDatabaseLabel(input)).toBe(input);
    });

    it.each([
      ["a right-to-left override", "\u202Eved-dorp", "ved-dorp"],
      ["isolates", "prod\u2066db\u2069", "proddb"],
      ["right-to-left marks", "\u200Fprod\u200E", "prod"],
      ["an Arabic letter mark", "prod\u061C", "prod"],
      ["a combining grapheme joiner", "pro\u034Fd", "prod"],
      ["a Hangul filler", "prod\u3164db", "proddb"],
      ["a zero-width space", "pro\u200Bd", "prod"],
      ["a soft hyphen", "pro\u00ADd", "prod"],
    ])("still removes %s from the shown text", (_name, input, expected) => {
      expect(formatDatabaseLabel(input)).toBe(expected);
    });

    it("never lets a direction control or a hidden character through", () => {
      // Code points, not a regex class: some of these combine with their
      // neighbour, which a character class can't express clearly.
      const dangerous = new Set([
        0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x200b, 0x200e, 0x200f, 0x202a,
        0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x3164,
        0xffa0,
      ]);

      for (const input of [
        "\u202EAcme\u034F prod\u2066x\u2069",
        "Ａｃｍｅ\u202E\u3164 db",
        "👨\u200D👩 \u200Fprod\u00AD",
        "Staging (postgres://u:p@h\u202E/db)",
        "Host=db\u2066;Database=app\u034F;Password=x",
      ]) {
        const found = Array.from(
          formatDatabaseLabel(input) ?? "",
          (character) => character.codePointAt(0) ?? 0,
        ).filter((codePoint) => dangerous.has(codePoint));

        expect(found).toEqual([]);
      }
    });

    it("shows the cleaned form once anything is cut or reduced", () => {
      expect(formatDatabaseLabel("Ａｃｍｅ password=s3cr3t")).toBe("Acme");
      expect(formatDatabaseLabel("👨\u200D👩 Prod token=abc")).toBe(
        "👨👩 Prod",
      );
    });

    it("is idempotent", () => {
      for (const input of [
        "👨\u200D👩\u200D👧 prod",
        "Ａｃｍｅ Ｐｒｏｄ",
        "\u202Eved-dorp",
        "Ａｃｍｅ password=s3cr3t",
      ]) {
        const once = formatDatabaseLabel(input);

        expect(formatDatabaseLabel(once)).toBe(once);
      }
    });

    it("stays fast near the length limit", () => {
      for (const input of [
        "👨\u200D👩\u200D👧 ".repeat(250),
        "\u034F".repeat(2000),
        "Ａ".repeat(2000),
      ]) {
        const start = performance.now();

        formatDatabaseLabel(input);
        expect(performance.now() - start).toBeLessThan(50);
      }
    });

    it("drops a label that only passes the limit before normalizing", () => {
      // U+FDFA becomes 18 characters under NFKC.
      expect(formatDatabaseLabel("\uFDFA".repeat(200))).toBeNull();
    });
  });

  it("never shows a secret disguised with hidden or look-alike characters", () => {
    // Deterministic fuzz: hidden characters and full-width letters at random
    // positions inside labels that hold the secret `s3cr3t`.
    let seed = 42;
    const random = () =>
      (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const hidden = [
      "\u200B",
      "\u200C",
      "\u200D",
      "\u00AD",
      "\u034F",
      "\uFE0F",
      "\u3164",
      "\uFFA0",
      "\u115F",
      "\u202E",
      "\u2066",
      "\u200F",
      "\u2060",
      "\uFEFF",
      "\u{E0041}",
    ];
    const fullWidth = (character: string) =>
      character >= "!" && character <= "~"
        ? String.fromCodePoint(character.codePointAt(0)! + 0xfee0)
        : character;
    const labels = [
      "Prod password=s3cr3t",
      "Prod api_key=s3cr3t",
      "Prod token: s3cr3t",
      "Host=db;Password=s3cr3t",
      "host=db password=s3cr3t",
      "Staging postgres://admin:s3cr3t@db.example.com/app",
      "Prod Bearer s3cr3t123",
      "Prod eyJs3cr3tAA.eyJs3cr3tBB.sig",
    ];

    const leaks: string[] = [];

    for (let index = 0; index < 4000; index++) {
      let input = "";

      for (const character of labels[index % labels.length]!) {
        input += random() < 0.15 ? fullWidth(character) : character;

        if (random() < 0.2) {
          input += hidden[Math.floor(random() * hidden.length)];
        }
      }

      const label = formatDatabaseLabel(input) ?? "";
      const visible = label
        .normalize("NFKC")
        .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, "");

      if (visible.includes("s3cr3t")) {
        leaks.push(input);
      }
    }

    // Lists the inputs that leaked, if any.
    expect(leaks).toEqual([]);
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
