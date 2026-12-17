import { describe, expect, it } from "vitest";

import { siblingDatabaseName } from "./index";

describe("siblingDatabaseName", () => {
  it("adds _many_tables to the main database's name", () => {
    expect(siblingDatabaseName("studio_bench")).toBe(
      "studio_bench_many_tables",
    );
  });

  it("refuses a name a connection URL must percent-encode, which postgres.js would not decode", () => {
    expect(() => siblingDatabaseName("bench+x")).toThrow(
      'The database name "bench+x" has characters a connection URL must percent-encode',
    );
    expect(() => siblingDatabaseName("bench$x")).toThrow(/percent-encode/);
    expect(siblingDatabaseName("Bench-x.1")).toBe("Bench-x.1_many_tables");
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
