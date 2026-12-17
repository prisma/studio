import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { NotDisposableDatabaseError } from "./guard";
import {
  createTemporaryRoot,
  DATABASE_URL_ENV,
  openBenchDatabase,
  resolveConnectionPassword,
  withTemporaryDirectory,
} from "./postgres";

afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * Opening a database the harness did not start, without a server: every case
 * here fails before or at the first connection. Nothing listens on port 1.
 */
describe("openBenchDatabase with STUDIO_BENCH_DATABASE_URL", () => {
  it.each([
    ["empty", ""],
    ["only whitespace", "  "],
  ])(
    "refuses a variable that is set but %s, instead of starting a throwaway server",
    async (_, value) => {
      // A secret that didn't resolve often arrives as an empty string.
      const attempt = openBenchDatabase({
        env: { [DATABASE_URL_ENV]: value },
      }).then(async (database) => {
        await database.close();
        return "started a throwaway server";
      });

      await expect(attempt).rejects.toThrow(
        "STUDIO_BENCH_DATABASE_URL is set but empty, so the benchmark won't start a throwaway server in its place. Set it to the connection string of a disposable database, or unset it.",
      );
    },
    30_000,
  );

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

  it("counts the process's PGPASSWORD, which postgres.js falls back to, when neither the URL nor env has one", async () => {
    vi.stubEnv("PGPASSWORD", "Sh0rt-pw");

    const error = await openBenchDatabase({
      env: { [DATABASE_URL_ENV]: "postgres://bench@127.0.0.1:1/studio_bench" },
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(NotDisposableDatabaseError);
    expect(String(error)).toContain(
      "the database password is shorter than 12 characters",
    );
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

  it("also points TEMP and TMP at the folder, which os.tmpdir() reads on Windows", async () => {
    vi.stubEnv("TEMP", "C:\\Users\\bench\\Temp");
    vi.stubEnv("TMP", undefined);
    let during: Array<string | undefined> = [];

    await withTemporaryDirectory("/private-bench-folder", () => {
      during = [process.env.TMPDIR, process.env.TEMP, process.env.TMP];
      return Promise.resolve();
    });

    expect(during).toEqual([
      "/private-bench-folder",
      "/private-bench-folder",
      "/private-bench-folder",
    ]);
    expect(process.env.TEMP).toBe("C:\\Users\\bench\\Temp");
    expect("TMP" in process.env).toBe(false);
  });

  it("runs overlapping calls one after the other and restores the original folder", async () => {
    const before = os.tmpdir();
    const seen: string[] = [];
    const action = (name: string) => async () => {
      seen.push(`${name} starts in ${os.tmpdir()}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      seen.push(`${name} ends in ${os.tmpdir()}`);
    };

    await Promise.all([
      withTemporaryDirectory("/folder-a", action("a")),
      withTemporaryDirectory("/folder-b", action("b")),
    ]);

    expect(seen).toEqual([
      "a starts in /folder-a",
      "a ends in /folder-a",
      "b starts in /folder-b",
      "b ends in /folder-b",
    ]);
    expect(os.tmpdir()).toBe(before);
  });
});

describe("createTemporaryRoot", () => {
  it("waits until no call has os.tmpdir() redirected, so a new folder never lands inside another server's", async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), "studio-bench-test-"));
    let createdRoot = "";

    try {
      await withTemporaryDirectory(base, async () => {
        const creating = createTemporaryRoot("studio-bench-pg-").then(
          (root) => {
            createdRoot = root;
          },
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(createdRoot).toBe("");
        void creating;
      });
      await vi.waitFor(() => expect(createdRoot).not.toBe(""));

      expect(path.dirname(createdRoot)).toBe(os.tmpdir());
      expect(path.basename(createdRoot)).toMatch(/^studio-bench-pg-/);
    } finally {
      await rm(base, { force: true, recursive: true });
      if (createdRoot) await rm(createdRoot, { force: true, recursive: true });
    }
  });
});

describe("resolveConnectionPassword", () => {
  it("keeps a URL that has its own password", () => {
    expect(
      resolveConnectionPassword(
        "postgres://bench:Long-enough-pw1@127.0.0.1/studio_bench",
        { PGPASSWORD: "Other-long-pw-2" },
      ),
    ).toEqual({
      connectionString:
        "postgres://bench:Long-enough-pw1@127.0.0.1/studio_bench",
      password: "Long-enough-pw1",
    });
  });

  it("writes PGPASSWORD into the URL, so every later client uses the password that was checked", () => {
    vi.stubEnv("PGPASSWORD", "Process-level-pw-3");

    expect(
      resolveConnectionPassword("postgres://bench@127.0.0.1/studio_bench", {
        PGPASSWORD: "Env-level-pw-4#",
      }),
    ).toEqual({
      connectionString:
        "postgres://bench:Env-level-pw-4%23@127.0.0.1/studio_bench",
      password: "Env-level-pw-4#",
    });
  });

  it("falls back to the process's PGPASSWORD, as postgres.js does", () => {
    vi.stubEnv("PGPASSWORD", "Process-level-pw-3");

    expect(
      resolveConnectionPassword("postgres://bench@127.0.0.1/studio_bench", {}),
    ).toEqual({
      connectionString:
        "postgres://bench:Process-level-pw-3@127.0.0.1/studio_bench",
      password: "Process-level-pw-3",
    });
  });

  it("returns no password when there is none", () => {
    vi.stubEnv("PGPASSWORD", "");

    expect(
      resolveConnectionPassword("postgres://bench@127.0.0.1/studio_bench", {}),
    ).toEqual({
      connectionString: "postgres://bench@127.0.0.1/studio_bench",
      password: undefined,
    });
  });
});
