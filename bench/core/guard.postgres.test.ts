import { spawn, spawnSync } from "node:child_process";
import { existsSync, type FSWatcher, readFileSync, watch } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { isBenchDependencyInstalled } from "./bench-dependencies";
import { findBunBinary, writeBunLauncher } from "./bun-binary";
import {
  DISPOSABLE_DATABASE_COMMENT,
  NotDisposableDatabaseError,
} from "./guard";
import {
  type BenchDatabase,
  createBenchSqlClient,
  DATABASE_URL_ENV,
  openBenchDatabase,
} from "./postgres";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** Ctrl-C reaches a process group, which only POSIX systems have. */
const canSendCtrlC =
  findBunBinary() !== undefined && process.platform !== "win32";

/** PostgreSQL uses System V shared memory on POSIX systems; `ipcs` lists it. */
const canCheckSharedMemory =
  process.platform !== "win32" && spawnSync("ipcs", ["-m"]).status === 0;

/** Whether System V shared memory segment `id` exists (`ipcs -m`). */
function sharedMemorySegmentExists(id: string): boolean {
  // Both macOS and Linux print the segment id in the second column.
  return spawnSync("ipcs", ["-m"], { encoding: "utf8" })
    .stdout.split("\n")
    .some((line) => line.trim().split(/\s+/)[1] === id);
}

/**
 * Runs against a real PostgreSQL server that the harness starts from the
 * embedded-postgres binaries, so the guard is checked against real catalog
 * behaviour. `guard.test.ts` covers every refusal without a server. Skipped
 * until `pnpm bench:install` has installed the benchmark dependencies.
 */
describe.skipIf(!isBenchDependencyInstalled("embedded-postgres"))(
  "disposable database guard on a real server",
  () => {
    let harnessDatabase: BenchDatabase;
    let admin: Sql;

    const urlFor = (database: string, password?: string) => {
      const url = new URL(harnessDatabase.connectionString);
      url.pathname = `/${database}`;
      if (password !== undefined) url.password = password;
      return url.toString();
    };
    const openFromEnv = (url: string) =>
      openBenchDatabase({ env: { [DATABASE_URL_ENV]: url } });

    beforeAll(async () => {
      harnessDatabase = await openBenchDatabase({ env: {} });
      admin = createBenchSqlClient(urlFor("postgres"), { max: 1 });

      await admin.unsafe("create database unmarked");
      await admin.unsafe("create database wrong_comment");
      await admin.unsafe(
        "comment on database wrong_comment is 'prisma-studio-bench: keep'",
      );
      await admin.unsafe("create database marked_by_hand");
      await admin.unsafe(
        `comment on database marked_by_hand is '${DISPOSABLE_DATABASE_COMMENT}'`,
      );
    }, 120_000);

    afterAll(async () => {
      await admin?.end({ timeout: 5 });
      await harnessDatabase?.close();
    });

    it("accepts the database the harness created and marked", async () => {
      expect(harnessDatabase.createdByHarness).toBe(true);
      expect(harnessDatabase.postgresVersion).toMatch(/^\d+\.\d+/);

      const [row] = await admin<{ comment: string }[]>`
      select shobj_description(oid, 'pg_database') as comment
      from pg_database where datname = 'studio_bench'
    `;
      expect(row?.comment).toBe(DISPOSABLE_DATABASE_COMMENT);
    });

    it("starts the server on 127.0.0.1 only, with no unix socket and scram-sha-256", async () => {
      const [settings] = await admin<
        {
          listen: string;
          sockets: string;
          encryption: string;
          methods: string[];
        }[]
      >`
        select
          current_setting('listen_addresses') as listen,
          current_setting('unix_socket_directories') as sockets,
          current_setting('password_encryption') as encryption,
          array(select distinct auth_method from pg_hba_file_rules) as methods
      `;

      expect(settings).toEqual({
        listen: "127.0.0.1",
        sockets: "",
        encryption: "scram-sha-256",
        methods: ["scram-sha-256"],
      });
    });

    it("deletes its temporary folder on close", async () => {
      const lines: string[] = [];
      const database = await openBenchDatabase({
        env: {},
        log: (line) => lines.push(line),
      });
      const folder = /server in (.+)$/.exec(lines[0] ?? "")?.[1] ?? "";

      expect(existsSync(folder)).toBe(true);
      await database.close();
      expect(existsSync(folder)).toBe(false);
    }, 120_000);

    it("closes, and deletes its folder, after the server has already stopped", async () => {
      const lines: string[] = [];
      const database = await openBenchDatabase({
        env: {},
        log: (line) => lines.push(line),
      });
      const folder = /server in (.+)$/.exec(lines[0] ?? "")?.[1] ?? "";
      const postmasterLines = readFileSync(
        path.join(folder, "data", "postmaster.pid"),
        "utf8",
      ).split("\n");
      const postmasterPid = Number(postmasterLines[0]);
      // Line 7 holds the shared memory key and id.
      const segmentId = postmasterLines[6]?.trim().split(/\s+/)[1] ?? "";

      try {
        // Like a crash: the server is gone before the harness stops it.
        process.kill(postmasterPid, "SIGKILL");
        await vi.waitFor(
          () => expect(() => process.kill(postmasterPid, 0)).toThrow(),
          { timeout: 10_000 },
        );

        await database.close();
        expect(existsSync(folder)).toBe(false);
      } finally {
        // A killed server can't remove its System V shared memory segment,
        // and macOS allows only 32, so every run of this test would use one
        // up. Remove it, as the server does when it stops normally.
        if (canCheckSharedMemory && /^\d+$/.test(segmentId)) {
          spawnSync("ipcrm", ["-m", segmentId]);
        }
      }

      if (canCheckSharedMemory) {
        // Without the id, the check below would pass without checking.
        expect(segmentId).toMatch(/^\d+$/);
        // ipcrm only marks a segment that the server's other processes still
        // have attached; it goes once they have exited.
        await vi.waitFor(
          () => expect(sharedMemorySegmentExists(segmentId)).toBe(false),
          { timeout: 10_000 },
        );
      }
    }, 30_000);

    // A terminal sends SIGINT to the whole process group. embedded-postgres's
    // own exit hook then stops its servers and exits the process, whether or
    // not close() has run or finished.
    async function foldersLeftAfterCtrlC(
      script: string,
      options: { pathPrefix?: string } = {},
    ): Promise<string[]> {
      const tmp = await mkdtemp(path.join(os.tmpdir(), "studio-bench-ctrl-c-"));

      try {
        const env = {
          ...process.env,
          PATH: [options.pathPrefix, process.env.PATH]
            .filter(Boolean)
            .join(path.delimiter),
          TMPDIR: tmp,
          TEMP: tmp,
          TMP: tmp,
        };
        // Bun itself, as `bun` on this PATH runs it: a launcher in between
        // can end with the signal, and its exit is not the run's.
        const bun = findBunBinary(env);

        if (bun === undefined) {
          throw new Error(`bun on ${env.PATH} did not report its binary.`);
        }

        const child = spawn(bun, ["-e", script], {
          cwd: REPO_ROOT,
          detached: true,
          env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        let interrupted = false;
        child.stderr.on("data", (chunk: Buffer) => {
          output += chunk.toString();
        });
        child.stdout.on("data", (chunk: Buffer) => {
          output += chunk.toString();

          if (!interrupted && output.includes("ready")) {
            interrupted = true;
            process.kill(-child.pid!, "SIGINT");
          }
        });
        const exit = await new Promise<{
          code: number | null;
          signal: string | null;
        }>((resolve, reject) => {
          child.on("error", reject);
          child.on("exit", (code, signal) => resolve({ code, signal }));
        });

        // Without this, a server that never started would leave no folder
        // either, and the test would pass without pressing Ctrl-C.
        if (!interrupted) {
          throw new Error(`The process exited before it was ready:\n${output}`);
        }

        if (exit.code !== 130 || exit.signal !== null) {
          throw new Error(
            `The process ended with ${JSON.stringify(exit)}, not exit code 130 after Ctrl-C:\n${output}`,
          );
        }

        return (await readdir(tmp)).filter((name) =>
          name.startsWith("studio-bench-pg-"),
        );
      } finally {
        await rm(tmp, { force: true, recursive: true });
      }
    }

    it.skipIf(!canSendCtrlC)(
      "deletes its folder when Ctrl-C ends the process before close()",
      async () => {
        expect(
          await foldersLeftAfterCtrlC(
            'import { openBenchDatabase } from "./bench/core/postgres.ts"; await openBenchDatabase({ env: {} }); console.log("ready"); setInterval(() => {}, 1000);',
          ),
        ).toEqual([]);
      },
      60_000,
    );

    it.skipIf(!canSendCtrlC)(
      "deletes its folder when Ctrl-C arrives and a handler calls close(), as the runner does",
      async () => {
        expect(
          await foldersLeftAfterCtrlC(
            'import { openBenchDatabase } from "./bench/core/postgres.ts"; const database = await openBenchDatabase({ env: {} }); process.once("SIGINT", () => { void database.close().finally(() => process.exit(130)); }); console.log("ready"); setInterval(() => {}, 1000);',
          ),
        ).toEqual([]);
      },
      60_000,
    );

    it.skipIf(!canSendCtrlC)(
      "deletes its folder when Ctrl-C arrives, with a launcher as bun on PATH",
      async () => {
        const launcherFolder = await mkdtemp(
          path.join(os.tmpdir(), "studio-bench-ctrl-c-"),
        );

        try {
          const launcherRan = await writeBunLauncher(
            launcherFolder,
            findBunBinary()!,
          );

          expect(
            await foldersLeftAfterCtrlC(
              'import { openBenchDatabase } from "./bench/core/postgres.ts"; const database = await openBenchDatabase({ env: {} }); process.once("SIGINT", () => { void database.close().finally(() => process.exit(130)); }); console.log("ready"); setInterval(() => {}, 1000);',
              { pathPrefix: launcherFolder },
            ),
          ).toEqual([]);
          // It answered the question for Bun's binary, so it was first on
          // the PATH and could run.
          expect(existsSync(launcherRan)).toBe(true);
        } finally {
          await rm(launcherFolder, { force: true, recursive: true });
        }
      },
      60_000,
    );

    it("writes initdb's password file inside its own folder", async () => {
      const passwordFiles: string[] = [];
      let watcher: FSWatcher | undefined;
      const database = await openBenchDatabase({
        env: {},
        log: (line) => {
          const folder = /server in (.+)$/.exec(line)?.[1];

          if (folder) {
            watcher = watch(folder, (_event, name) => {
              if (String(name).startsWith("pg-password-")) {
                passwordFiles.push(String(name));
              }
            });
          }
        },
      });

      watcher?.close();
      await database.close();
      expect(passwordFiles).not.toEqual([]);
    }, 120_000);

    it("accepts a database someone marked disposable by hand and names it in the label", async () => {
      const database = await openFromEnv(urlFor("marked_by_hand"));

      expect(database.createdByHarness).toBe(false);
      expect(database.label).toBe(
        `PostgreSQL ${harnessDatabase.postgresVersion} (database "marked_by_hand" from ${DATABASE_URL_ENV})`,
      );
    });

    it("refuses a database without the disposable comment", async () => {
      await expect(openFromEnv(urlFor("unmarked"))).rejects.toThrow(
        new NotDisposableDatabaseError(
          `Refusing to use database "unmarked": it is not marked disposable. The benchmark drops and creates tables, so it only runs on a database it created or one marked with: COMMENT ON DATABASE "unmarked" IS '${DISPOSABLE_DATABASE_COMMENT}';`,
        ),
      );
    });

    it("refuses a database with a different comment", async () => {
      await expect(openFromEnv(urlFor("wrong_comment"))).rejects.toThrow(
        /"wrong_comment": it is not marked disposable/,
      );
    });

    it("refuses the system databases even when they are marked", async () => {
      await admin.unsafe(
        `comment on database postgres is '${DISPOSABLE_DATABASE_COMMENT}'`,
      );

      try {
        await expect(openFromEnv(urlFor("postgres"))).rejects.toThrow(
          /"postgres": it is a system database/,
        );
      } finally {
        await admin.unsafe("comment on database postgres is null");
      }
    });

    it("says the password was wrong, without echoing it", async () => {
      const wrongPassword = "wrong-Pa55word";
      const error = await openFromEnv(
        urlFor("marked_by_hand", wrongPassword),
      ).catch((caught: unknown) => caught);

      expect(error).not.toBeInstanceOf(NotDisposableDatabaseError);
      expect(String(error)).toMatch(
        /^Error: Could not connect to the database in STUDIO_BENCH_DATABASE_URL: password authentication failed/,
      );
      expect(String(error)).not.toContain(wrongPassword);
    });
  },
);
