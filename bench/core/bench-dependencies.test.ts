import { describe, expect, it, vi } from "vitest";

import {
  BenchDependenciesMissingError,
  isBenchDependencyInstalled,
  loadEmbeddedPostgres,
} from "./bench-dependencies";

// Every file looks missing, as on a machine that never ran `pnpm bench:install`.
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  existsSync: () => false,
}));

describe("loading a benchmark dependency that is not installed", () => {
  it("says to run pnpm bench:install instead of failing to import", async () => {
    expect(isBenchDependencyInstalled("embedded-postgres")).toBe(false);
    await expect(loadEmbeddedPostgres()).rejects.toThrow(
      new BenchDependenciesMissingError("embedded-postgres"),
    );
    expect(
      String(new BenchDependenciesMissingError("embedded-postgres")),
    ).toContain("Run `pnpm bench:install`");
  });
});
