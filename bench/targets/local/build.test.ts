import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Metafile } from "esbuild";
import { afterEach, describe, expect, it } from "vitest";

import {
  assertBenchBuild,
  assertBuiltFromDist,
  benchBuildEnvironment,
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
});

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

  it("points each source entry at its dist/ file", () => {
    const entries = [...redirects];
    const sourceExists = (source: string) =>
      [source, `${source}.ts`, `${source}.tsx`].some((path) =>
        existsSync(path),
      );

    expect(entries.filter(([source]) => !sourceExists(source))).toEqual([]);
    expect(
      entries.filter(
        ([, target]) => !target.startsWith(resolve(repoRoot, "dist") + "/"),
      ),
    ).toEqual([]);
  });
});

describe("benchBuildEnvironment", () => {
  it("builds with CI=true and without the benchmark's own variables", () => {
    expect(
      benchBuildEnvironment({
        CI: undefined,
        PATH: "/usr/bin",
        STUDIO_BENCH_DATABASE_URL: "postgres://bench@db/studio_bench",
        STUDIO_BENCH_SCALE: "0.01",
      }),
    ).toEqual({ CI: "true", PATH: "/usr/bin" });
  });
});

describe("assertBenchBuild", () => {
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

  it("refuses a dist/ the benchmark did not build", async () => {
    const repo = await fakeRepo();

    await expect(assertBenchBuild(repo)).rejects.toThrow(
      "dist/ was not built by the benchmark",
    );
  });

  it("accepts the dist/ it built, until something rebuilds it", async () => {
    const repo = await fakeRepo();
    await writeBenchBuildStamp(repo);

    await expect(assertBenchBuild(repo)).resolves.toBeUndefined();

    // A plain `pnpm build` rewrites the file.
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    await writeFile(join(repo, "dist/ui/index.js"), "export { dev };");

    await expect(assertBenchBuild(repo)).rejects.toThrow(
      "dist/ was not built by the benchmark",
    );
  });
});
