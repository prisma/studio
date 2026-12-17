import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseRunOptions } from "./run";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

describe("parseRunOptions", () => {
  it("defaults to the full run", () => {
    expect(parseRunOptions([])).toEqual({
      scale: 1,
      warmupRuns: 1,
      measuredRuns: 5,
      only: undefined,
      outDirectory: path.join(REPO_ROOT, "bench-results"),
    });
  });

  it("reads every option", () => {
    expect(
      parseRunOptions([
        "--scale",
        "0.01",
        "--warmup",
        "0",
        "--runs",
        "3",
        "--only",
        "rows5m",
        "--out",
        "/tmp/bench",
      ]),
    ).toEqual({
      scale: 0.01,
      warmupRuns: 0,
      measuredRuns: 3,
      only: "rows5m",
      outDirectory: "/tmp/bench",
    });
  });

  it("resolves a relative results folder from the repository root", () => {
    const options = parseRunOptions(["--out", "out/results"]);
    expect(options !== "help" && options.outDirectory).toBe(
      path.join(REPO_ROOT, "out/results"),
    );
  });

  it("shows the help", () => {
    expect(parseRunOptions(["--help"])).toBe("help");
  });

  it.each([
    [["--runs", "0"], /--runs must be a whole number from 1 to 1000/],
    [["--runs", "2.5"], /--runs must be a whole number/],
    [["--warmup=-1"], /--warmup must be a whole number from 0 to 1000/],
    [["--scale", "100"], /--scale must be a number/],
    [["--only", "rows5n"], /No scenario id contains "rows5n"/],
    [["--database", "postgres://x"], /Unknown option '--database'/],
    [["postgres://user:secret@host/db"], /Unexpected argument/],
  ])("rejects %j", (argv, message) => {
    expect(() => parseRunOptions(argv)).toThrow(message);
  });
});
