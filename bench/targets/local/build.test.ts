import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Metafile } from "esbuild";
import { describe, expect, it } from "vitest";

import { assertBuiltFromDist, getDistRedirects } from "./build";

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
