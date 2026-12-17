import {
  execFileSync,
  type spawn,
  type SpawnOptions,
} from "node:child_process";
import { EventEmitter } from "node:events";
import { constants, existsSync, readFileSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve, sep, win32 } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import type { Metafile } from "esbuild";
import { afterEach, describe, expect, it } from "vitest";

import {
  assertBenchBuild,
  assertBuiltFromDist,
  benchBuildEnvironment,
  buildPackage,
  captureBuildSourceState,
  getDistRedirects,
  writeBenchBuildStamp,
} from "./build";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const clientPath = fileURLToPath(new URL("client.tsx", import.meta.url));

const metafile = (inputs: string[]) =>
  ({
    inputs: Object.fromEntries(
      inputs.map((input) => [input, { bytes: 1, imports: [] }]),
    ),
    outputs: {},
  }) as unknown as Metafile;

describe("assertBuiltFromDist", () => {
  it("accepts a bundle made of dist/, dependencies and the benchmark page", () => {
    expect(() =>
      assertBuiltFromDist(
        metafile([
          "dist/ui/index.js",
          "node_modules/react/index.js",
          "bench/targets/local/client.tsx",
        ]),
        repoRoot,
      ),
    ).not.toThrow();
  });

  it.each(["ui/studio/Studio.tsx", "data/bff/bff-client.ts", "lib/utils.ts"])(
    "refuses a bundle that includes the source file %s",
    (input) => {
      expect(() =>
        assertBuiltFromDist(metafile(["dist/ui/index.js", input]), repoRoot),
      ).toThrow(`includes Studio source files instead of dist/: ${input}`);
    },
  );

  it.each(["ui/studio/Studio.tsx", "data/bff/bff-client.ts", "lib/utils.ts"])(
    "refuses the source file %s on Windows too",
    (input) => {
      expect(() =>
        assertBuiltFromDist(
          metafile(["dist/ui/index.js", input]),
          "C:\\repo",
          win32,
        ),
      ).toThrow(`includes Studio source files instead of dist/: ${input}`);
    },
  );

  it("accepts dist/ on Windows", () => {
    expect(() =>
      assertBuiltFromDist(
        metafile(["dist/ui/index.js", "node_modules/react/index.js"]),
        "C:\\repo",
        win32,
      ),
    ).not.toThrow();
  });
});

/**
 * Whether `path` is inside `dir`. `paths` is the platform's `node:path`; a
 * test below passes `win32` and `posix` to check both kinds of path.
 */
const isInside = (
  dir: string,
  path: string,
  paths: { resolve: typeof resolve; sep: string } = { resolve, sep },
) => path.startsWith(paths.resolve(dir) + paths.sep);

describe("getDistRedirects", () => {
  const redirects = getDistRedirects(repoRoot);

  it("redirects every Studio import of the benchmark page to dist/", () => {
    const imports = [
      ...readFileSync(clientPath, "utf8").matchAll(
        /^import (?:.+ from )?"(\.{1,2}\/[^"]+)";$/gm,
      ),
    ].map((match) => resolve(dirname(clientPath), match[1]!));

    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((path) => !redirects.has(path))).toEqual([]);
  });

  it("checks that a file is inside dist/ by the platform's path rules", () => {
    expect([
      isInside("C:\\repo\\dist", "C:\\repo\\dist\\ui\\index.js", win32),
      isInside("C:\\repo\\dist", "C:\\repo\\dist-old\\ui\\index.js", win32),
      isInside("/repo/dist", "/repo/dist/ui/index.js", posix),
      isInside("/repo/dist", "/repo/dist-old/ui/index.js", posix),
    ]).toEqual([true, false, true, false]);
  });

  it("points each source entry at its dist/ file", () => {
    const entries = [...redirects];
    const sourceExists = (source: string) =>
      [source, `${source}.ts`, `${source}.tsx`].some((path) =>
        existsSync(path),
      );

    expect(entries.filter(([source]) => !sourceExists(source))).toEqual([]);
    expect(
      entries.filter(
        ([, target]) => !isInside(resolve(repoRoot, "dist"), target),
      ),
    ).toEqual([]);
  });
});

let root: string | undefined;

afterEach(async () => {
  if (root) await rm(root, { force: true, recursive: true });
  root = undefined;
});

async function fakeRepo() {
  root = await mkdtemp(join(tmpdir(), "studio-bench-stamp-"));
  await mkdir(join(root, "dist/ui"), { recursive: true });
  await writeFile(join(root, "dist/ui/index.js"), "export {};");
  return root;
}

describe("benchBuildEnvironment", () => {
  it("passes the build only the variables it needs, and CI=true", () => {
    expect(
      benchBuildEnvironment({
        CI: undefined,
        BROWSERSLIST_ENV: "legacy",
        HOME: "/home/bench",
        NODE_ENV: "production",
        NODE_OPTIONS: "--require ./patch.js",
        PATH: "/usr/bin",
        STUDIO_BENCH_DATABASE_URL: "postgres://bench@db/studio_bench",
        STUDIO_BENCH_SCALE: "0.01",
      }),
    ).toEqual({ CI: "true", HOME: "/home/bench", PATH: "/usr/bin" });
  });
});

describe("buildPackage", () => {
  it("runs pnpm build in that environment and records the build", async () => {
    const repo = await fakeRepo();
    const calls: unknown[] = [];
    const fakeSpawn = ((
      command: string,
      args: string[],
      options: SpawnOptions,
    ) => {
      calls.push({ args, command, cwd: options.cwd, env: options.env });
      const child = Object.assign(new EventEmitter(), {
        stderr: new PassThrough(),
        stdout: new PassThrough(),
      });
      void writeFile(join(repo, "dist/ui/index.js"), "export { built };").then(
        () => child.emit("exit", 0),
      );
      return child;
    }) as unknown as typeof spawn;

    await buildPackage(repo, () => {}, {
      env: { HOME: "/home/bench", NODE_ENV: "production", PATH: "/usr/bin" },
      source: "source-a",
      spawn: fakeSpawn,
    });

    expect(calls).toEqual([
      {
        args: ["build"],
        command: "pnpm",
        cwd: repo,
        env: { CI: "true", HOME: "/home/bench", PATH: "/usr/bin" },
      },
    ]);
    await expect(assertBenchBuild(repo, "source-a")).resolves.toBeUndefined();
  });
});

describe("assertBenchBuild", () => {
  const indexJs = (repo: string) => join(repo, "dist/ui/index.js");
  // A whole second, so the file system keeps it exactly.
  const builtAt = 1_700_000_000;

  it("refuses a dist/ the benchmark did not build", async () => {
    const repo = await fakeRepo();

    await expect(assertBenchBuild(repo, "source-a")).rejects.toThrow(
      "Run without --skip-build",
    );
  });

  it("accepts the dist/ it built from the same source", async () => {
    const repo = await fakeRepo();
    await writeBenchBuildStamp(repo, "source-a");

    await expect(assertBenchBuild(repo, "source-a")).resolves.toBeUndefined();
  });

  it("refuses a dist/ built from other source, such as another commit", async () => {
    const repo = await fakeRepo();
    await writeBenchBuildStamp(repo, "source-a");

    await expect(assertBenchBuild(repo, "source-b")).rejects.toThrow(
      "Run without --skip-build",
    );
  });

  it("refuses a dist/ rebuilt since, even at the same size", async () => {
    const repo = await fakeRepo();
    await utimes(indexJs(repo), builtAt, builtAt);
    await writeBenchBuildStamp(repo, "source-a");

    await writeFile(indexJs(repo), "export {z}");
    await utimes(indexJs(repo), builtAt + 60, builtAt + 60);

    await expect(assertBenchBuild(repo, "source-a")).rejects.toThrow(
      "Run without --skip-build",
    );
  });

  // The stamp hashes content: the same bytes are the build it recorded.
  it("accepts a dist/ rewritten since with the same bytes", async () => {
    const repo = await fakeRepo();
    await utimes(indexJs(repo), builtAt, builtAt);
    await writeBenchBuildStamp(repo, "source-a");

    await writeFile(indexJs(repo), "export {};");
    await utimes(indexJs(repo), builtAt + 60, builtAt + 60);

    await expect(assertBenchBuild(repo, "source-a")).resolves.toBeUndefined();
  });

  it("refuses a dist/ rebuilt since, even with the same time", async () => {
    const repo = await fakeRepo();
    await utimes(indexJs(repo), builtAt, builtAt);
    await writeBenchBuildStamp(repo, "source-a");

    await writeFile(indexJs(repo), "export { dev };");
    await utimes(indexJs(repo), builtAt, builtAt);

    await expect(assertBenchBuild(repo, "source-a")).rejects.toThrow(
      "Run without --skip-build",
    );
  });

  /** A `dist/` with the other files the local target loads, then stamped. */
  async function stampedRepo() {
    const repo = await fakeRepo();
    await mkdir(join(repo, "dist/data/bff"), { recursive: true });
    await writeFile(join(repo, "dist/data/bff/index.js"), "export {};");
    await writeFile(join(repo, "dist/ui/index.css"), "body {}");
    await writeFile(join(repo, "dist/chunk-a.js"), "export {};");
    await writeBenchBuildStamp(repo, "source-a");
    return repo;
  }

  // An entry point the target loads, and a chunk only those entry points import.
  it.each(["data/bff/index.js", "chunk-a.js"])(
    "refuses a dist/ with %s edited since",
    async (file) => {
      const repo = await stampedRepo();

      await appendFile(join(repo, "dist", file), "// edit\n");

      await expect(assertBenchBuild(repo, "source-a")).rejects.toThrow(
        "Run without --skip-build",
      );
    },
  );

  it("refuses a dist/ with an edit that keeps a file's size and time", async () => {
    const repo = await stampedRepo();
    const bff = join(repo, "dist/data/bff/index.js");
    await utimes(bff, builtAt, builtAt);
    await writeBenchBuildStamp(repo, "source-a");

    await writeFile(bff, "export {y}");
    await utimes(bff, builtAt, builtAt);

    await expect(assertBenchBuild(repo, "source-a")).rejects.toThrow(
      "Run without --skip-build",
    );
  });

  it("refuses a dist/ with a file added since", async () => {
    const repo = await stampedRepo();

    await writeFile(join(repo, "dist/chunk-x.js"), "export {};");

    await expect(assertBenchBuild(repo, "source-a")).rejects.toThrow(
      "Run without --skip-build",
    );
  });

  it("refuses a dist/ with a file removed since", async () => {
    const repo = await stampedRepo();

    await rm(join(repo, "dist/ui/index.css"));

    await expect(assertBenchBuild(repo, "source-a")).rejects.toThrow(
      "Run without --skip-build",
    );
  });

  it("refuses a stamp written before it recorded every file", async () => {
    const repo = await stampedRepo();
    // The earlier stamp: only dist/ui/index.js, as it is on disk now.
    const { mtimeMs, size } = await stat(indexJs(repo));
    await writeFile(
      join(repo, "node_modules/.cache/studio-bench/build-stamp.json"),
      JSON.stringify({ mtimeMs, size, source: "source-a" }),
    );

    await expect(assertBenchBuild(repo, "source-a")).rejects.toThrow(
      "Run without --skip-build",
    );
  });

  // Reading a named pipe waits for a writer, so it must not be read.
  it.skipIf(process.platform === "win32")(
    "refuses a dist/ holding a named pipe without waiting on it",
    async () => {
      const repo = await stampedRepo();
      const pipe = join(repo, "dist/pipe");
      execFileSync("mkfifo", [pipe]);

      const result = await Promise.race([
        assertBenchBuild(repo, "source-a").then(
          () => "accepted",
          (error: Error) => error.message,
        ),
        new Promise<string>((done) => setTimeout(done, 2000, "still waiting")),
      ]);
      // Release a read that is still waiting, so the test ends either way.
      await open(pipe, constants.O_WRONLY | constants.O_NONBLOCK).then(
        (file) => file.close(),
        () => {},
      );

      expect(result).toContain("Run without --skip-build");
    },
  );
});

describe("captureBuildSourceState", () => {
  function git(repo: string, ...args: string[]) {
    execFileSync(
      "git",
      [
        "-c",
        "user.email=bench@example.com",
        "-c",
        "user.name=bench",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: repo, stdio: "ignore" },
    );
  }

  it("changes with Studio's source, but not with the benchmark's own files", async () => {
    const repo = await mkdtemp(join(tmpdir(), "studio-bench-source-"));
    root = repo;
    await mkdir(join(repo, "ui"));
    await mkdir(join(repo, "bench"));
    await writeFile(join(repo, "ui/a.ts"), "export const a = 1;");
    await writeFile(join(repo, "bench/b.ts"), "export const b = 1;");
    git(repo, "init", "-q");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "first");
    const clean = captureBuildSourceState(repo);

    expect(clean).toEqual(expect.any(String));
    expect(captureBuildSourceState(repo)).toBe(clean);

    // The benchmark's own files, edited, new or committed.
    await writeFile(join(repo, "bench/b.ts"), "export const b = 2;");
    await writeFile(join(repo, "bench/c.ts"), "export const c = 1;");
    expect(captureBuildSourceState(repo)).toBe(clean);
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "bench only");
    expect(captureBuildSourceState(repo)).toBe(clean);

    // Studio's source, edited, new or committed.
    await writeFile(join(repo, "ui/a.ts"), "export const a = 2;");
    expect(captureBuildSourceState(repo)).not.toBe(clean);
    await writeFile(join(repo, "ui/a.ts"), "export const a = 1;");
    expect(captureBuildSourceState(repo)).toBe(clean);

    await writeFile(join(repo, "ui/new.ts"), "export const n = 1;");
    expect(captureBuildSourceState(repo)).not.toBe(clean);
    await rm(join(repo, "ui/new.ts"));

    await writeFile(join(repo, "ui/a.ts"), "export const a = 2;");
    git(repo, "commit", "-q", "-am", "studio change");
    expect(captureBuildSourceState(repo)).not.toBe(clean);
  });

  // `git diff` leaves out edits to files marked this way.
  it.each(["--assume-unchanged", "--skip-worktree"])(
    "changes with an edit to a Studio file marked %s",
    async (flag) => {
      const repo = await mkdtemp(join(tmpdir(), "studio-bench-source-"));
      root = repo;
      await mkdir(join(repo, "ui"));
      await mkdir(join(repo, "bench"));
      await writeFile(join(repo, "ui/a.ts"), "export const a = 1;");
      await writeFile(join(repo, "bench/b.ts"), "export const b = 1;");
      git(repo, "init", "-q");
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "first");
      git(repo, "update-index", flag, "ui/a.ts", "bench/b.ts");
      const clean = captureBuildSourceState(repo);

      expect(clean).toEqual(expect.any(String));

      await writeFile(join(repo, "ui/a.ts"), "export const a = 2;");
      expect(captureBuildSourceState(repo)).not.toBe(clean);
      await writeFile(join(repo, "ui/a.ts"), "export const a = 1;");
      expect(captureBuildSourceState(repo)).toBe(clean);

      // The benchmark's own files still don't count.
      await writeFile(join(repo, "bench/b.ts"), "export const b = 2;");
      expect(captureBuildSourceState(repo)).toBe(clean);

      // A marked file that isn't on disk, as in a sparse checkout.
      await rm(join(repo, "ui/a.ts"));
      expect(captureBuildSourceState(repo)).toEqual(expect.any(String));
      expect(captureBuildSourceState(repo)).not.toBe(clean);
    },
  );

  it("is undefined outside a git checkout", async () => {
    const repo = await fakeRepo();

    expect(captureBuildSourceState(repo)).toBeUndefined();
  });
});
