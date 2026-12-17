import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** The real pnpm, looked up before the fake one goes first on PATH. */
function findPnpm(): string {
  const found = spawnSync("sh", ["-c", "command -v pnpm"], {
    encoding: "utf8",
  });
  const path = found.stdout.trim();
  if (found.status !== 0 || path === "") {
    throw new Error("pnpm is not on PATH");
  }
  return path;
}

// A stand-in for the pnpm that `pnpm bench` calls: it records each call's
// arguments on one line, separated by tabs, and fails for the scripts named
// in FAKE_PNPM_FAIL. So no benchmark runs.
const FAKE_PNPM = [
  "#!/bin/sh",
  'printf "%s\\t" "$@" >> "$FAKE_PNPM_LOG"',
  'printf "\\n" >> "$FAKE_PNPM_LOG"',
  'case " $FAKE_PNPM_FAIL " in *" $1 "*) exit 1 ;; esac',
  "",
].join("\n");

// `pnpm bench` runs through `sh`, and the stand-in is a shell script.
describe.skipIf(process.platform === "win32")("pnpm bench", () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) rmSync(dir, { force: true, recursive: true });
    dir = undefined;
  });

  /** Runs the real `pnpm bench <args>` with the fake pnpm first on PATH. */
  function runBench(args: string[], failing: string[] = []) {
    const pnpm = findPnpm();
    dir = mkdtempSync(join(tmpdir(), "studio-bench-script-"));
    const log = join(dir, "calls.log");
    const fake = join(dir, "pnpm");
    writeFileSync(fake, FAKE_PNPM);
    chmodSync(fake, 0o755);

    const result = spawnSync(pnpm, ["bench", ...args], {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        FAKE_PNPM_FAIL: failing.join(" "),
        FAKE_PNPM_LOG: log,
        PATH: `${dir}:${process.env.PATH ?? ""}`,
      },
    });
    const calls = existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => line.split("\t").slice(0, -1))
      : [];
    return { calls, status: result.status };
  }

  it("runs the query benchmark, then the browser benchmark, with the same flags", () => {
    const { calls, status } = runBench([
      "--scale",
      "0.01",
      "--out",
      "results dir",
    ]);
    expect(calls).toEqual([
      ["bench:data", "--scale", "0.01", "--out", "results dir"],
      ["bench:ui", "--scale", "0.01", "--out", "results dir"],
    ]);
    expect(status).toBe(0);
  }, 30_000);

  it("doesn't start the browser benchmark when the query benchmark fails", () => {
    const { calls, status } = runBench(["--scale", "0.01"], ["bench:data"]);
    expect(calls).toEqual([["bench:data", "--scale", "0.01"]]);
    expect(status).not.toBe(0);
  }, 30_000);

  it("fails when the browser benchmark fails", () => {
    const { calls, status } = runBench([], ["bench:ui"]);
    expect(calls).toEqual([["bench:data"], ["bench:ui"]]);
    expect(status).not.toBe(0);
  }, 30_000);
});
