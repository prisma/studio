import { describe, expect, it } from "vitest";

import {
  buildDemoConfig,
  isDemoStrictModeRequested,
  resolveDemoAiEnabled,
  resolveDemoAiProvider,
  resolveDemoDatabaseLabel,
  resolveDemoDocumentTitle,
} from "./config";

describe("buildDemoConfig", () => {
  it("returns the demo config without any Agentation settings", () => {
    const config = buildDemoConfig({
      aiEnabled: true,
      bootId: "boot-123",
      databaseEnabled: true,
      seededAt: "2026-03-09T10:00:00.000Z",
      streamsUrl: "/api/streams",
    });

    expect(config).toEqual({
      ai: {
        enabled: true,
      },
      bootId: "boot-123",
      database: {
        enabled: true,
      },
      queries: {
        enabled: true,
      },
      seededAt: "2026-03-09T10:00:00.000Z",
      streams: {
        url: "/api/streams",
      },
    });
    expect("agentation" in config).toBe(false);
  });

  it("omits the seeded timestamp when the demo is using external data sources", () => {
    const config = buildDemoConfig({
      aiEnabled: false,
      bootId: "boot-456",
      databaseEnabled: false,
      seededAt: null,
      streamsUrl: "/api/streams",
    });

    expect(config).toEqual({
      ai: {
        enabled: false,
      },
      bootId: "boot-456",
      database: {
        enabled: false,
      },
      queries: {
        enabled: false,
      },
      streams: {
        url: "/api/streams",
      },
    });
    expect("seededAt" in config).toBe(false);
  });

  it("passes the database label so the Studio sidebar and tab title can name the database", () => {
    const config = buildDemoConfig({
      aiEnabled: false,
      bootId: "boot-789",
      databaseEnabled: true,
      databaseLabel: "localhost:51214/template1",
    });

    expect(config.database).toEqual({
      enabled: true,
      label: "localhost:51214/template1",
    });
  });

  it("omits the database label when the demo has no database", () => {
    const config = buildDemoConfig({
      aiEnabled: false,
      bootId: "boot-790",
      databaseEnabled: false,
      databaseLabel: "localhost:51214/template1",
    });

    expect(config.database).toEqual({ enabled: false });
  });

  it("tells Studio to leave the tab title alone when the demo turns it off", () => {
    const config = buildDemoConfig({
      aiEnabled: false,
      bootId: "boot-791",
      databaseEnabled: true,
      databaseLabel: "localhost:51214/template1",
      documentTitle: false,
    });

    expect(config.database).toEqual({
      documentTitle: false,
      enabled: true,
      label: "localhost:51214/template1",
    });
  });

  it("allows query insights to be disabled independently from the database", () => {
    const config = buildDemoConfig({
      aiEnabled: false,
      bootId: "boot-789",
      databaseEnabled: true,
      queryInsightsEnabled: false,
    });

    expect(config.queries.enabled).toBe(false);
    expect(config.database.enabled).toBe(true);
  });
});

describe("resolveDemoAiEnabled", () => {
  it("returns false when no Anthropic key is configured", () => {
    expect(
      resolveDemoAiEnabled({
        anthropicApiKey: "",
        envValue: "true",
      }),
    ).toBe(false);
  });

  it("returns false when no provider key is configured", () => {
    expect(
      resolveDemoAiEnabled({
        anthropicApiKey: "",
        envValue: "true",
        nodecodeApiKey: "",
        orcaRouterApiKey: "",
      }),
    ).toBe(false);
  });

  it("defaults to enabled when only the OrcaRouter key exists", () => {
    expect(
      resolveDemoAiEnabled({
        orcaRouterApiKey: "sk-orca-test",
      }),
    ).toBe(true);
  });

  it("defaults to enabled when only the Nodecode key exists", () => {
    expect(
      resolveDemoAiEnabled({
        nodecodeApiKey: "sk-nc-test",
      }),
    ).toBe(true);
  });

  it("accepts an explicit false env override when Nodecode is configured", () => {
    expect(
      resolveDemoAiEnabled({
        envValue: "false",
        nodecodeApiKey: "sk-nc-test",
      }),
    ).toBe(false);
  });

  it("defaults to enabled when the Anthropic key exists", () => {
    expect(
      resolveDemoAiEnabled({
        anthropicApiKey: "sk-ant-test",
      }),
    ).toBe(true);
  });

  it("accepts an explicit false env override", () => {
    expect(
      resolveDemoAiEnabled({
        anthropicApiKey: "sk-ant-test",
        envValue: "false",
      }),
    ).toBe(false);
    expect(
      resolveDemoAiEnabled({
        anthropicApiKey: "sk-ant-test",
        envValue: "0",
      }),
    ).toBe(false);
  });

  it("accepts an explicit true env override", () => {
    expect(
      resolveDemoAiEnabled({
        anthropicApiKey: "sk-ant-test",
        envValue: " true ",
      }),
    ).toBe(true);
  });

  it("ignores unrecognized env values and keeps the default enabled state", () => {
    expect(
      resolveDemoAiEnabled({
        anthropicApiKey: "sk-ant-test",
        envValue: "maybe",
      }),
    ).toBe(true);
  });
});

describe("resolveDemoAiProvider", () => {
  it("returns null when no provider key is configured", () => {
    expect(
      resolveDemoAiProvider({
        anthropicApiKey: "   ",
        nodecodeApiKey: "",
        orcaRouterApiKey: "",
      }),
    ).toBeNull();
  });

  it("selects Nodecode when only NODECODE_API_KEY is set", () => {
    expect(
      resolveDemoAiProvider({
        nodecodeApiKey: "sk-nc-test",
      }),
    ).toBe("nodecode");
  });

  it("prefers Nodecode over Anthropic when both are set", () => {
    expect(
      resolveDemoAiProvider({
        anthropicApiKey: "sk-ant-test",
        nodecodeApiKey: "sk-nc-test",
      }),
    ).toBe("nodecode");
  });

  it("prefers OrcaRouter over Nodecode and Anthropic when all are set", () => {
    expect(
      resolveDemoAiProvider({
        anthropicApiKey: "sk-ant-test",
        nodecodeApiKey: "sk-nc-test",
        orcaRouterApiKey: "sk-orca-test",
      }),
    ).toBe("orcarouter");
  });
});

describe("resolveDemoDatabaseLabel", () => {
  const connectionString =
    "postgres://postgres:postgres@localhost:51214/template1?sslmode=disable";

  it("cleans the connection URL when no label is configured", () => {
    expect(resolveDemoDatabaseLabel({ connectionString })).toBe(
      "localhost:51214/template1",
    );
  });

  it("uses a configured label, cleaned like a host-supplied one", () => {
    const label = resolveDemoDatabaseLabel({
      connectionString,
      envValue:
        "Staging (postgres://admin:s3cr3t@db.example.com:5432/app?api_key=sk_live_123)",
    });

    expect(label).toBe("Staging (db.example.com:5432/app)");
    expect(label).not.toContain("s3cr3t");
    expect(label).not.toContain("sk_live_123");
  });

  it("passes no label when the configured label is empty, so Studio shows the name the database reports", () => {
    expect(resolveDemoDatabaseLabel({ connectionString, envValue: "" })).toBe(
      null,
    );
  });
});

describe("resolveDemoDocumentTitle", () => {
  it("names the database in the tab title by default", () => {
    expect(resolveDemoDocumentTitle(undefined)).toBe(true);
    expect(resolveDemoDocumentTitle("unrecognised")).toBe(true);
  });

  it("turns the tab title off with a false value, as an embedding host would", () => {
    expect(resolveDemoDocumentTitle("0")).toBe(false);
    expect(resolveDemoDocumentTitle("false")).toBe(false);
  });
});

describe("isDemoStrictModeRequested", () => {
  it("is off by default", () => {
    expect(isDemoStrictModeRequested("")).toBe(false);
    expect(isDemoStrictModeRequested("?table=users")).toBe(false);
  });

  it("turns on for truthy strict query values", () => {
    expect(isDemoStrictModeRequested("?strict=1")).toBe(true);
    expect(isDemoStrictModeRequested("?strict=true")).toBe(true);
    expect(isDemoStrictModeRequested("?foo=bar&strict=ON")).toBe(true);
  });

  it("stays off for falsy or unknown strict query values", () => {
    expect(isDemoStrictModeRequested("?strict=0")).toBe(false);
    expect(isDemoStrictModeRequested("?strict=false")).toBe(false);
    expect(isDemoStrictModeRequested("?strict=")).toBe(false);
    expect(isDemoStrictModeRequested("?strict=maybe")).toBe(false);
  });
});
