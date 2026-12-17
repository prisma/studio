import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { captureEnvironment, captureStudioInfo } from "./environment";
import { createSampleResults } from "./sample-results";

describe("captureStudioInfo", () => {
  let repo: string;
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        // Independent of the machine's git config: no signing, no hooks.
        ...["-c", "user.name=Bench", "-c", "user.email=bench@example.com"],
        ...["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"],
        ...args,
      ],
      { cwd: repo, stdio: "ignore" },
    );

  beforeEach(async () => {
    repo = await mkdtemp(path.join(os.tmpdir(), "studio-bench-git-"));
    await writeFile(path.join(repo, "package.json"), '{"version":"1.2.3"}');
    git("init", "--quiet");
    git("add", "package.json");
    git("commit", "--quiet", "-m", "init");
  });

  afterEach(async () => {
    await rm(repo, { force: true, recursive: true });
  });

  it("records the package version and the commit", () => {
    expect(captureStudioInfo(repo)).toEqual({
      version: "1.2.3",
      commit: expect.stringMatching(/^[0-9a-f]{40}$/) as string,
    });
  });

  it("marks the commit -dirty when a tracked file has local changes", async () => {
    await writeFile(path.join(repo, "package.json"), '{"version":"1.2.4"}');

    expect(captureStudioInfo(repo).commit).toMatch(/^[0-9a-f]{40}-dirty$/);
  });

  it("ignores untracked files, such as results files", async () => {
    await writeFile(path.join(repo, "data-20261215T213014Z.json"), "{}");

    expect(captureStudioInfo(repo).commit).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("captureEnvironment", () => {
  it("records the machine with memory in SI megabytes", () => {
    const environment = captureEnvironment({ postgres: "17.12" });

    expect(environment).toMatchObject({
      memoryMb: Math.round(os.totalmem() / 1_000_000),
      postgres: "17.12",
      os: `${os.type()} ${os.release()} ${os.arch()}`,
    });
    expect(environment.cpuCount).toBeGreaterThanOrEqual(1);
  });
});

describe("createSampleResults", () => {
  it("records a full 40-character commit, as captureStudioInfo does", () => {
    expect(createSampleResults().studio.commit).toMatch(/^[0-9a-f]{40}$/);
  });
});
