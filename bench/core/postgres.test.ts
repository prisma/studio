import os from "node:os";

import { describe, expect, it } from "vitest";

import { NotDisposableDatabaseError } from "./guard";
import {
  DATABASE_URL_ENV,
  openBenchDatabase,
  withTemporaryDirectory,
} from "./postgres";

/**
 * Opening a database the harness did not start, without a server: every case
 * here fails before or at the first connection. Nothing listens on port 1.
 */
describe("openBenchDatabase with STUDIO_BENCH_DATABASE_URL", () => {
  it.each([
    ["postgres", "postgres://postgres:postgres@127.0.0.1:1/studio_bench"],
    ["a short password", "postgres://bench:Sh0rt-pw@127.0.0.1:1/studio_bench"],
  ])(
    "refuses %s before connecting, because it would match ordinary text",
    async (_, url) => {
      const error = await openBenchDatabase({
        env: { [DATABASE_URL_ENV]: url },
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(NotDisposableDatabaseError);
      expect(String(error)).toContain(
        "the database password is shorter than 12 characters",
      );
      expect(String(error)).not.toContain("Sh0rt-pw");
    },
  );

  it("counts PGPASSWORD as the password when the URL has none", async () => {
    await expect(
      openBenchDatabase({
        env: {
          [DATABASE_URL_ENV]: "postgres://bench@127.0.0.1:1/studio_bench",
          PGPASSWORD: "Sh0rt-pw",
        },
      }),
    ).rejects.toThrow(/shorter than 12 characters/);
  });

  it("says it could not connect, with the cause and without the password", async () => {
    const password = "a-Long-enough-pa55word";
    const error = await openBenchDatabase({
      env: {
        [DATABASE_URL_ENV]: `postgres://bench:${password}@127.0.0.1:1/studio_bench`,
      },
    }).catch((caught: unknown) => caught);

    expect(String(error)).toMatch(
      new RegExp(
        `^Error: Could not connect to the database in ${DATABASE_URL_ENV}: .*ECONNREFUSED`,
      ),
    );
    expect(String(error)).not.toContain(password);
  });

  it("gives the cause when every address of the host refuses, as localhost can", async () => {
    const error = await openBenchDatabase({
      env: {
        [DATABASE_URL_ENV]:
          "postgres://bench:a-Long-enough-pa55word@localhost:1/studio_bench",
      },
    }).catch((caught: unknown) => caught);

    expect(String(error)).toMatch(/: .*ECONNREFUSED/);
  });
});

describe("withTemporaryDirectory", () => {
  it("points os.tmpdir() at the folder while the action runs, then restores it", async () => {
    const before = os.tmpdir();
    let during = "";

    await withTemporaryDirectory("/private-bench-folder", () => {
      during = os.tmpdir();
      return Promise.resolve();
    });

    expect(during).toBe("/private-bench-folder");
    expect(os.tmpdir()).toBe(before);
  });

  it("restores os.tmpdir() when the action fails", async () => {
    const before = os.tmpdir();

    await expect(
      withTemporaryDirectory("/private-bench-folder", () =>
        Promise.reject(new Error("initdb failed")),
      ),
    ).rejects.toThrow("initdb failed");
    expect(os.tmpdir()).toBe(before);
  });
});
