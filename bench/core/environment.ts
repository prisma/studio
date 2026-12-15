import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

import { isCI, provider } from "std-env";

import type { BenchEnvironment, StudioInfo } from "./format";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * Hardware and runtime the benchmark ran on. Recorded with every result so
 * numbers from different machines are never compared by accident.
 */
export function captureEnvironment(
  extra: Pick<BenchEnvironment, "browser" | "postgres"> = {},
): BenchEnvironment {
  const cpus = os.cpus();
  const versions = process.versions as NodeJS.ProcessVersions & {
    bun?: string;
  };

  return {
    os: `${os.type()} ${os.release()} ${os.arch()}`,
    cpuModel: cpus[0]?.model.trim() || "unknown",
    cpuCount: Math.max(1, cpus.length),
    memoryMb: Math.round(os.totalmem() / 1_000_000),
    node: versions.node,
    ...(versions.bun ? { bun: versions.bun } : {}),
    ...extra,
    ci: isCI,
    ...(isCI && provider ? { runner: provider } : {}),
  };
}

/**
 * The Studio version from package.json and the current commit. The commit
 * gets a `-dirty` suffix when tracked files have uncommitted changes, so a
 * run with a local patch can never pass for a run of the commit itself.
 */
export function captureStudioInfo(repoRoot: string = REPO_ROOT): StudioInfo {
  const packageJson = JSON.parse(
    readFileSync(`${repoRoot}/package.json`, "utf8"),
  ) as { version?: string };

  return {
    version: packageJson.version ?? "unknown",
    commit: getCommit(repoRoot),
  };
}

function getCommit(repoRoot: string): string {
  try {
    const commit = git(repoRoot, ["rev-parse", "HEAD"]);
    const status = git(repoRoot, [
      "status",
      "--porcelain",
      "--untracked-files=no",
    ]);

    return status.length > 0 ? `${commit}-dirty` : commit;
  } catch {
    return "unknown";
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}
