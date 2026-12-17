import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";
import { afterEach, describe, expect, it } from "vitest";

import { isBenchDependencyInstalled } from "../core/bench-dependencies";
import { findBunBinary } from "../core/bun-binary";

const RUN_SCRIPT = fileURLToPath(new URL("./run.ts", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
// It builds the package, seeds PostgreSQL and drives Chromium, like
// run.postgres.test.ts. Windows has no process groups or SIGINT for
// process.kill(-pid).
const canRun =
  process.env.STUDIO_INCLUDE_HEAVY_LOCAL_TESTS === "1" &&
  process.platform !== "win32" &&
  findBunBinary() !== undefined &&
  isBenchDependencyInstalled("embedded-postgres") &&
  isBenchDependencyInstalled("@duckdb/node-api") &&
  existsSync(chromium.executablePath());

/** Whether any process in process group `pgid` is still running. */
function isGroupRunning(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The command lines that name `folder`, as Chromium's names its profile. */
function processesUsing(folder: string): string[] {
  return execFileSync("ps", ["-Ao", "command"], { encoding: "utf8" })
    .split("\n")
    .filter((command) => command.includes(folder));
}

/** Waits up to `waitMs` for `done()`, and returns its last answer. */
async function waitFor(done: () => boolean, waitMs: number): Promise<boolean> {
  const deadline = Date.now() + waitMs;

  while (!done() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  return done();
}

/**
 * Ctrl-C in the terminal during a scenario: `pnpm bench:ui` runs
 * `bun bench/ui/run.ts`, and the terminal sends SIGINT to its whole process
 * group, PostgreSQL included. Playwright starts Chromium in a group of its
 * own and closes it on SIGINT.
 */
describe.skipIf(!canRun)(
  "pressing Ctrl-C during a pnpm bench:ui scenario",
  () => {
    const folders: string[] = [];
    const groups: number[] = [];

    afterEach(async () => {
      // A test that times out leaves its run going in its own process group:
      // stop it as Ctrl-C does, or kill it, before deleting its folders.
      for (const pgid of groups.splice(0)) {
        for (const signal of ["SIGINT", "SIGKILL"] as const) {
          try {
            process.kill(-pgid, signal);
          } catch {
            break;
          }

          if (await waitFor(() => !isGroupRunning(pgid), 30_000)) {
            break;
          }
        }
      }

      for (const folder of folders.splice(0)) {
        await rm(folder, { force: true, recursive: true });
      }
    }, 90_000);

    it("ends the run: starts no other scenario, writes no results file, exits 130 and leaves nothing behind", async () => {
      const tmp = await mkdtemp(path.join(os.tmpdir(), "bench-ui-ctrl-c-"));
      const out = await mkdtemp(path.join(os.tmpdir(), "bench-ui-ctrl-c-"));
      folders.push(tmp, out);
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        TMPDIR: tmp,
        TEMP: tmp,
        TMP: tmp,
      };
      delete env.STUDIO_BENCH_DATABASE_URL;
      // Bun itself, not a launcher that may end with the signal instead.
      const bun = findBunBinary(env)!;
      const child = spawn(
        bun,
        [
          RUN_SCRIPT,
          "--scale",
          "0.01",
          "--only",
          "grid.arrow-keys",
          "--out",
          out,
        ],
        {
          cwd: REPO_ROOT,
          detached: true,
          env,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const pgid = child.pid!;
      groups.push(pgid);
      let output = "";
      let ctrlCScheduled = false;
      let ctrlCSent = false;
      const onOutput = (chunk: Buffer) => {
        output += chunk.toString();

        // A moment into the first of the three arrow-key scenarios, so its
        // first run has a page open.
        if (
          !ctrlCScheduled &&
          output.includes("[bench:ui] running grid.arrow-keys.r25")
        ) {
          ctrlCScheduled = true;
          setTimeout(() => {
            try {
              process.kill(-pgid, "SIGINT");
              ctrlCSent = true;
            } catch {
              // The run has already ended; reported below.
            }
          }, 1_500);
        }
      };
      child.stdout.on("data", onOutput);
      child.stderr.on("data", onOutput);

      const exit = await new Promise<{
        code: number | null;
        signal: string | null;
      }>((resolve) =>
        child.on("exit", (code, signal) => resolve({ code, signal })),
      );

      if (!ctrlCSent) {
        throw new Error(`The run ended before Ctrl-C was sent:\n${output}`);
      }

      // Only the first of the three scenarios started.
      expect(output).toContain("[bench:ui] running grid.arrow-keys.r25");
      expect(output).not.toMatch(
        /\[bench:ui\] running grid\.arrow-keys\.r(100|500)/,
      );
      expect(output).not.toMatch(/ failed: /);
      expect(await readdir(out)).toEqual([]);
      expect(exit).toEqual({ code: 130, signal: null });
      // No server, build process or Chromium outlives the run, and the
      // server's folder, the page bundle and Chromium's profile are gone.
      // (The build leaves Node's compile cache in TMPDIR, which is not the
      // benchmark's.)
      expect(await waitFor(() => !isGroupRunning(pgid), 10_000)).toBe(true);
      await waitFor(() => processesUsing(tmp).length === 0, 10_000);
      expect(processesUsing(tmp)).toEqual([]);
      expect(
        (await readdir(tmp)).filter(
          (name) =>
            name.startsWith("studio-bench-") || name.startsWith("playwright"),
        ),
      ).toEqual([]);
    }, 900_000);
  },
);
