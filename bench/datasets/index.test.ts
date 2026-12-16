import { describe, expect, it } from "vitest";

import { siblingDatabaseName } from "./index";

describe("siblingDatabaseName", () => {
  it("adds _many_tables to the main database's name", () => {
    expect(siblingDatabaseName("studio_bench")).toBe(
      "studio_bench_many_tables",
    );
  });

  it("refuses a name PostgreSQL would cut at 63 bytes, which would break the next run", () => {
    const longest = "a".repeat(63 - "_many_tables".length);

    expect(siblingDatabaseName(longest)).toHaveLength(63);
    expect(() => siblingDatabaseName(`${longest}b`)).toThrow(
      /at most 51 bytes/,
    );
    expect(() => siblingDatabaseName(`${"é".repeat(26)}`)).toThrow(
      /at most 51 bytes/,
    );
  });
});
