import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "tsup";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";

import tsupConfig from "../../tsup.config";

const rootPath = fileURLToPath(new URL("../../", import.meta.url));
const entries = ["data", "ui"] as const;

let outDir = "";

afterAll(() => {
  if (outDir) {
    rmSync(outDir, { force: true, recursive: true });
  }
});

/** Names exported by the minified ESM bundle, read from its final export list. */
function readRuntimeExports(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const lists = [...source.matchAll(/exports*{([^}]*)}/g)];
  const match = lists.at(-1);

  if (!match) {
    throw new Error(`Could not find the export list of ${file}`);
  }

  return match[1]!
    .split(",")
    .map(
      (specifier) =>
        specifier
          .trim()
          .split(/\s+as\s+/)
          .pop()!,
    )
    .filter(Boolean)
    .sort();
}

/** Names the bundled `.d.ts` declares as values (not as types only). */
function readDeclaredValueExports(file: string): string[] {
  const program = ts.createProgram([file], {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    types: [],
  });
  const checker = program.getTypeChecker();
  const moduleSymbol = checker.getSymbolAtLocation(
    program.getSourceFile(file)!,
  );

  if (!moduleSymbol) {
    throw new Error(`${file} is not a module`);
  }

  return checker
    .getExportsOfModule(moduleSymbol)
    .filter((symbol) => {
      // `export { type X }` / `export type { X }` stays type-only for consumers.
      if (
        symbol.declarations?.some((declaration) =>
          ts.isTypeOnlyImportOrExportDeclaration(declaration),
        )
      ) {
        return false;
      }

      const resolved =
        symbol.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(symbol)
          : symbol;

      if (!resolved.declarations?.length) {
        throw new Error(
          `${file} re-exports ${symbol.name} from a module that does not resolve`,
        );
      }

      return (resolved.flags & ts.SymbolFlags.Value) !== 0;
    })
    .map((symbol) => symbol.name)
    .sort();
}

describe("bundled declaration files", () => {
  it(
    "declare no value export that the runtime bundle lacks",
    async () => {
      // Build inside the repo so the bundled `.d.ts` can resolve its imports (for example `nuqs`).
      const cacheDir = join(rootPath, "node_modules/.cache");
      mkdirSync(cacheDir, { recursive: true });
      outDir = mkdtempSync(join(cacheDir, "studio-dts-"));

      await build({
        ...tsupConfig,
        banner: undefined,
        clean: false,
        config: false,
        entry: {
          "data/index": join(rootPath, "data/index.ts"),
          "ui/index": join(rootPath, "ui/index.tsx"),
        },
        format: ["esm"],
        metafile: false,
        outDir,
        silent: true,
        sourcemap: false,
      });

      for (const entry of entries) {
        const runtime = new Set(
          readRuntimeExports(join(outDir, entry, "index.js")),
        );
        const declared = readDeclaredValueExports(
          join(outDir, entry, "index.d.ts"),
        );
        const missingAtRuntime = declared.filter((name) => !runtime.has(name));

        expect({ [entry]: missingAtRuntime }).toEqual({ [entry]: [] });
      }
    },
    10 * 60_000,
  );
});
