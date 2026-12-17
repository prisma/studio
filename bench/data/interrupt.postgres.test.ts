import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { isBenchDependencyInstalled } from "../core/bench-dependencies";
import { findBunBinary } from "../core/bun-binary";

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
    // Bun itself, as `bun` on this PATH runs it: a launcher in between would
    // die from Ctrl-C first, and its exit is not the run's.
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
    const left = (await readdir(tmp)).filter((name) =>
      name.startsWith("studio-bench-"),
    );

    return { exit, interrupted, left, output };
  }

  it("while the server starts: stops it and deletes its folder", async () => {
    const run = await interruptRun(/Starting a throwaway PostgreSQL server/);

    expect(run.interrupted).toBe(true);
    expect(run.left).toEqual([]);
    expect(run.exit).toEqual({ code: 130, signal: null });
  }, 120_000);

  it("while TPC-H data is generated: also deletes the CSV export", async () => {
    const run = await interruptRun(/Generating TPC-H data/);

    expect(run.interrupted).toBe(true);
    expect(run.left).toEqual([]);
    expect(run.exit).toEqual({ code: 130, signal: null });
  }, 120_000);

  it("while the server starts, with a launcher as bun on PATH: sees Bun's own exit", async () => {
    // Like npm's Node.js wrapper for Bun or a version manager's shim: it
    // runs Bun as a child process, and Ctrl-C ends it at once.
    const launcherFolder = await mkdtemp(
      path.join(os.tmpdir(), "studio-bench-ctrl-c-"),
    );
    folders.push(launcherFolder);
    await writeFile(
      path.join(launcherFolder, "bun"),
      [
        `#!${process.execPath}`,
        'const { spawnSync } = require("node:child_process");',
        `const run = spawnSync(${JSON.stringify(findBunBinary())}, process.argv.slice(2), { stdio: "inherit" });`,
        "process.exit(run.status ?? 1);",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );

    const run = await interruptRun(/Starting a throwaway PostgreSQL server/, {
      pathPrefix: launcherFolder,
    });

    expect(run.interrupted).toBe(true);
    expect(run.left).toEqual([]);
    expect(run.exit).toEqual({ code: 130, signal: null });
  }, 120_000);
});
