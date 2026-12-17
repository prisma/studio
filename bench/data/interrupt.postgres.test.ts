import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { isBenchDependencyInstalled } from "../core/bench-dependencies";
import { findBunBinary, writeBunLauncher } from "../core/bun-binary";

const RUN_SCRIPT = fileURLToPath(new URL("./run.ts", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
// Windows has no process groups or SIGINT for process.kill(-pid).
const canSendCtrlC =
  findBunBinary() !== undefined && process.platform !== "win32";

/** Whether any process in process group `pgid` is still running. */
function isGroupRunning(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stops process group `pgid` as Ctrl-C does, so the run can clean up after
 * itself, and kills it if it is still running after that. Returns whether
 * the group has stopped.
 */
async function stopGroup(pgid: number): Promise<boolean> {
  const steps = [
    { signal: "SIGINT", waitMs: 30_000 },
    { signal: "SIGKILL", waitMs: 10_000 },
  ] as const;

  for (const { signal, waitMs } of steps) {
    if (!isGroupRunning(pgid)) {
      return true;
    }

    try {
      process.kill(-pgid, signal);
    } catch {
      break;
    }

    const deadline = Date.now() + waitMs;

    while (isGroupRunning(pgid) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  return !isGroupRunning(pgid);
}

/**
 * Ctrl-C in the terminal: `pnpm bench:data` runs `bun bench/data/run.ts`,
 * and the terminal sends SIGINT to its whole process group, PostgreSQL
 * included. Nothing the run created may be left in the temporary folder.
 */
describe.skipIf(
  !canSendCtrlC ||
    !isBenchDependencyInstalled("embedded-postgres") ||
    !isBenchDependencyInstalled("@duckdb/node-api"),
)("pressing Ctrl-C during pnpm bench:data", () => {
  const folders: string[] = [];
  const groups: number[] = [];

  afterEach(async () => {
    // A test that times out leaves its run going in its own process group,
    // so stop the group before deleting the folders it works in.
    const running: number[] = [];

    for (const pgid of groups.splice(0)) {
      if (!(await stopGroup(pgid))) {
        running.push(pgid);
      }
    }

    const testFolders = folders.splice(0);

    if (running.length > 0) {
      throw new Error(
        `Process group ${running.join(", ")} is still running after SIGINT and SIGKILL, so its folders are kept: ${testFolders.join(", ")}`,
      );
    }

    for (const folder of testFolders) {
      await rm(folder, { force: true, recursive: true });
    }
  }, 60_000);

  async function interruptRun(
    trigger: RegExp,
    options: { pathPrefix?: string } = {},
  ) {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "studio-bench-ctrl-c-"));
    const out = await mkdtemp(path.join(os.tmpdir(), "studio-bench-ctrl-c-"));
    folders.push(tmp, out);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: [options.pathPrefix, process.env.PATH]
        .filter(Boolean)
        .join(path.delimiter),
      TMPDIR: tmp,
      TEMP: tmp,
      TMP: tmp,
    };
    delete env.STUDIO_BENCH_DATABASE_URL;
    // Bun itself, as `bun` on this PATH runs it: a launcher in between can
    // end with the signal, and its exit is not the run's.
    const bun = findBunBinary(env);

    if (bun === undefined) {
      throw new Error(`bun on ${env.PATH} did not report its binary.`);
    }

    const child = spawn(bun, [RUN_SCRIPT, "--scale", "0.01", "--out", out], {
      cwd: REPO_ROOT,
      detached: true,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    groups.push(child.pid!);
    let output = "";
    let interrupted = false;
    const onOutput = (chunk: Buffer) => {
      output += chunk.toString();

      if (!interrupted && trigger.test(output)) {
        interrupted = true;
        process.kill(-child.pid!, "SIGINT");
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
    // A run that stopped before the trigger, for example because it could
    // not download DuckDB's extension, leaves no folder either.
    if (!interrupted) {
      throw new Error(`The run ended before Ctrl-C was sent:\n${output}`);
    }

    const left = (await readdir(tmp)).filter((name) =>
      name.startsWith("studio-bench-"),
    );

    return { exit, left };
  }

  it("while the server starts: stops it and deletes its folder", async () => {
    const run = await interruptRun(/Starting a throwaway PostgreSQL server/);

    expect(run.left).toEqual([]);
    expect(run.exit).toEqual({ code: 130, signal: null });
  }, 120_000);

  it("while TPC-H data is generated: also deletes the CSV export", async () => {
    const run = await interruptRun(/Generating TPC-H data/);

    expect(run.left).toEqual([]);
    expect(run.exit).toEqual({ code: 130, signal: null });
  }, 120_000);

  it("while the server starts, with a launcher as bun on PATH: sees Bun's own exit", async () => {
    const launcherFolder = await mkdtemp(
      path.join(os.tmpdir(), "studio-bench-ctrl-c-"),
    );
    folders.push(launcherFolder);
    const launcherRan = await writeBunLauncher(
      launcherFolder,
      findBunBinary()!,
    );

    const run = await interruptRun(/Starting a throwaway PostgreSQL server/, {
      pathPrefix: launcherFolder,
    });

    // The launcher answered the test's question for Bun's binary, so it was
    // first on the PATH and could run (a temporary folder mounted noexec
    // would skip it).
    expect(existsSync(launcherRan)).toBe(true);
    expect(run.left).toEqual([]);
    expect(run.exit).toEqual({ code: 130, signal: null });
  }, 120_000);
});
