#!/usr/bin/env bun
/**
 * Build the Studio PPG demo for deployment to Prisma Compute.
 *
 * Pre-builds browser assets (client JS via Bun.build, CSS via PostCSS), then
 * bundles server.ts with the pre-built assets injected through a virtual
 * module. `@prisma/dev` emits hashed PGlite runtime assets during Bun
 * bundling, but the current Compute boot path still expects stable filenames
 * like `pglite.wasm`, so this build also copies the Prisma Dev runtime assets
 * into the bundle directory with their canonical names.
 *
 * Usage (from the repo root):
 *
 *   bun demo/ppg-dev/build-compute.ts [outdir] [--runtime-module <file>]
 *
 * `--runtime-module` names a module that exports:
 *   - `appPort: number`
 *   - `startRuntime(): Promise<DemoRuntime>` (see `DemoRuntime` in `demo/ppg-dev/runtime.ts`)
 * Another Composer app uses it to run this server as one of its own services,
 * with its own port and data sources, instead of the hosted demo's.
 *
 * Deploy:
 *
 *   pnpm exec prisma deploy module.ts --stage <branch-name>
 */

import { existsSync, realpathSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { createRequire } from "node:module";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { pathToFileURL } from "node:url";

import { copyPrismaDevRuntimeAssets } from "@prisma/dev";
import postcss, { type AcceptedPlugin } from "postcss";

const studioRoot = resolve(import.meta.dirname, "../..");
const runtimeModuleFlagIndex = process.argv.indexOf("--runtime-module");
const runtimeModuleArgument =
  runtimeModuleFlagIndex === -1
    ? null
    : process.argv[runtimeModuleFlagIndex + 1];

if (
  runtimeModuleFlagIndex !== -1 &&
  (!runtimeModuleArgument || runtimeModuleArgument.startsWith("--"))
) {
  console.error("[build] Error: --runtime-module requires a file path.");
  process.exit(1);
}

const runtimeModulePath = runtimeModuleArgument
  ? resolve(runtimeModuleArgument)
  : null;
const outDirArgument = process.argv[2];
const outDir = resolve(
  outDirArgument && !outDirArgument.startsWith("--")
    ? outDirArgument
    : "dist-compute",
);
const require = createRequire(import.meta.url);

if (
  !existsSync(join(studioRoot, "package.json")) ||
  !existsSync(join(studioRoot, "demo/ppg-dev/client.tsx")) ||
  !existsSync(join(studioRoot, "ui/index.css"))
) {
  console.error("[build] Error: could not locate the Studio repo root.");
  process.exit(1);
}

if (runtimeModulePath) {
  if (!existsSync(runtimeModulePath)) {
    console.error(
      `[build] Error: --runtime-module file does not exist: ${runtimeModulePath}`,
    );
    process.exit(1);
  }

  const runtimeModuleStat = await stat(runtimeModulePath);
  if (!runtimeModuleStat.isFile()) {
    console.error(
      `[build] Error: --runtime-module must point to a file: ${runtimeModulePath}`,
    );
    process.exit(1);
  }

  const insideOutDir =
    isPathInsideDir(runtimeModulePath, outDir) ||
    (existsSync(outDir) &&
      isPathInsideDir(realpathSync(runtimeModulePath), realpathSync(outDir)));

  if (insideOutDir) {
    console.error(
      `[build] Error: --runtime-module (${runtimeModulePath}) cannot be inside the output directory (${outDir}).`,
    );
    process.exit(1);
  }
}

console.log("[build] Studio root:", studioRoot);
console.log("[build] Output dir: ", outDir);

console.log("[build] Building client JS...");

const pkg = (await Bun.file(join(studioRoot, "package.json")).json()) as Record<
  string,
  unknown
>;

const clientBuild = await Bun.build({
  define: { VERSION_INJECTED_AT_BUILD_TIME: JSON.stringify(pkg.version) },
  entrypoints: [join(studioRoot, "demo/ppg-dev/client.tsx")],
  format: "esm",
  minify: true,
  sourcemap: "none",
  splitting: false,
  target: "browser",
});

if (!clientBuild.success) {
  console.error("[build] Client JS build failed:");
  for (const log of clientBuild.logs) console.error("  ", log.message);
  process.exit(1);
}

const jsOutput = clientBuild.outputs.find((o) => o.path.endsWith(".js"));

if (!jsOutput) {
  console.error("[build] Client build produced no JS output.");
  process.exit(1);
}

const appScript = await jsOutput.text();

const assetEntries: Array<[string, string, string]> = [];

for (const output of clientBuild.outputs) {
  if (output === jsOutput) continue;
  const name = `/${basename(output.path)}`;
  const base64 = Buffer.from(await output.arrayBuffer()).toString("base64");
  assetEntries.push([name, base64, contentTypeForExt(extname(output.path))]);
}

console.log(`[build] Client JS: ${(appScript.length / 1024).toFixed(1)} KB`);

if (assetEntries.length > 0) {
  console.log(`[build] Additional browser assets: ${assetEntries.length}`);
}

console.log("[build] Processing CSS with PostCSS...");

const postcssConfigHref = pathToFileURL(
  join(studioRoot, "postcss.config.mjs"),
).href;
const postcssConfig = (await import(postcssConfigHref)) as {
  default: { plugins: AcceptedPlugin[] };
};

const cssEntrypoint = join(studioRoot, "ui/index.css");
const cssSource = await Bun.file(cssEntrypoint).text();
const cssResult = await postcss(postcssConfig.default.plugins).process(
  cssSource,
  { from: cssEntrypoint },
);
const appStyles = cssResult.css;

console.log(`[build] CSS: ${(appStyles.length / 1024).toFixed(1)} KB`);

console.log("[build] Bundling production server...");

const outParent = dirname(outDir);
await mkdir(outParent, { recursive: true });
const stagingDir = await mkdtemp(
  join(outParent, `.${basename(outDir)}-staging-`),
);
const stagingBundleDir = join(stagingDir, "bundle");

try {
  await mkdir(stagingBundleDir, { recursive: true });

  const assetsModuleSource = generateAssetsModule(
    appScript,
    appStyles,
    assetEntries,
  );

  const serverBuild = await Bun.build({
    entrypoints: [join(studioRoot, "demo/ppg-dev/server.ts")],
    minify: false,
    outdir: stagingBundleDir,
    plugins: [
      {
        name: "prebuilt-assets",
        setup(build) {
          build.onResolve({ filter: /^virtual:prebuilt-assets$/ }, () => ({
            path: "virtual:prebuilt-assets",
            namespace: "prebuilt",
          }));
          build.onLoad({ filter: /.*/, namespace: "prebuilt" }, () => ({
            contents: assetsModuleSource,
            loader: "js",
          }));
        },
      },
    ],
    sourcemap: "none",
    target: "bun",
  });

  if (!serverBuild.success) {
    console.error("[build] Server bundle failed:");
    for (const log of serverBuild.logs) console.error("  ", log.message);
    await rm(stagingDir, { force: true, recursive: true });
    process.exit(1);
  }

  // Rename the output to a deterministic name.
  const produced = serverBuild.outputs[0];
  const producedPath = produced?.path;
  const stagedBundlePath = join(stagingBundleDir, "server.bundle.js");

  if (producedPath && producedPath !== stagedBundlePath) {
    await rename(producedPath, stagedBundlePath);
  }

  const copiedRuntimeAssets =
    await copyPrismaDevRuntimeAssets(stagingBundleDir);
  console.log(
    `[build] Copied Prisma Dev runtime assets: ${copiedRuntimeAssets.length}`,
  );

  await bundlePrismaStreamsTouchAssets(stagingDir);
  console.log("[build] Bundled Prisma Streams worker assets.");

  // Replace the output directory only after the staged bundle is complete.
  const backupDir = existsSync(outDir) ? `${stagingDir}-prev` : null;
  if (backupDir) {
    await rename(outDir, backupDir);
  }

  try {
    await rename(stagingDir, outDir);
  } catch (swapError) {
    if (backupDir && existsSync(backupDir) && !existsSync(outDir)) {
      await rename(backupDir, outDir);
    }
    throw swapError;
  }

  if (backupDir) {
    await rm(backupDir, { force: true, recursive: true });
  }
} catch (error) {
  await rm(stagingDir, { force: true, recursive: true });
  throw error;
}

const finalPath = join(outDir, "bundle", "server.bundle.js");
const { size: bundleBytes } = await stat(finalPath);
console.log(
  `[build] Server bundle: ${(bundleBytes / 1024 / 1024).toFixed(2)} MB`,
);

const allEntries = await readdir(outDir, { recursive: true });
const entryStats = await Promise.all(
  allEntries.map(async (f) => {
    const s = await stat(join(outDir, f));
    return { isFile: s.isFile(), size: s.size };
  }),
);
const fileCount = entryStats.filter((e) => e.isFile).length;
const totalSize = entryStats.reduce(
  (sum, e) => (e.isFile ? sum + e.size : sum),
  0,
);

console.log(`[build] Output: ${outDir}`);
console.log(
  `[build] Files: ${fileCount}, total: ${(totalSize / 1024 / 1024).toFixed(2)} MB`,
);
console.log("[build] Done!");

function isPathInsideDir(targetPath: string, dirPath: string): boolean {
  const rel = relative(dirPath, targetPath);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
}

function contentTypeForExt(ext: string): string {
  const types: Record<string, string> = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml; charset=utf-8",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
  };
  return types[ext] ?? "application/octet-stream";
}

function generateAssetsModule(
  script: string,
  styles: string,
  assets: Array<[string, string, string]>,
): string {
  const mapEntries = assets
    .map(
      ([path, b64, ct]) =>
        `  [${JSON.stringify(path)}, { bytes: Buffer.from(${JSON.stringify(b64)}, "base64").buffer, contentType: ${JSON.stringify(ct)} }]`,
    )
    .join(",\n");

  const runtimeLines = runtimeModulePath
    ? [
        `export { appPort, startRuntime } from ${JSON.stringify(runtimeModulePath)};`,
      ]
    : [
        `import service from ${JSON.stringify(join(studioRoot, "demo/ppg-dev/compute-service.ts"))};`,
        `export { startComputeRuntime as startRuntime } from ${JSON.stringify(join(studioRoot, "demo/ppg-dev/compute-runtime.ts"))};`,
        "export const appPort = service.port();",
      ];

  return [
    ...runtimeLines,
    `export const appScript = ${JSON.stringify(script)};`,
    `export const appStyles = ${JSON.stringify(styles)};`,
    `export const builtAssets = new Map([\n${mapEntries}\n]);`,
  ].join("\n");
}

async function bundlePrismaStreamsTouchAssets(outDir: string): Promise<void> {
  const prismaDevPackagePath = require.resolve("@prisma/dev/package.json");
  const prismaDevRequire = createRequire(prismaDevPackagePath);
  const streamsLocalPackagePath = prismaDevRequire.resolve(
    "@prisma/streams-local/package.json",
  );
  const streamsLocalRoot = dirname(streamsLocalPackagePath);
  const sourceDir = join(streamsLocalRoot, "dist", "touch");
  const workerEntrypoint = join(sourceDir, "processor_worker.js");
  const hashVendorDir = join(sourceDir, "hash_vendor");
  const touchOutDir = join(outDir, "touch");

  if (!existsSync(workerEntrypoint) || !existsSync(hashVendorDir)) {
    throw new Error(
      `Could not locate Prisma Streams worker assets at ${sourceDir}.`,
    );
  }

  await mkdir(touchOutDir, { recursive: true });

  const workerBuild = await Bun.build({
    entrypoints: [workerEntrypoint],
    format: "esm",
    minify: false,
    outdir: touchOutDir,
    sourcemap: "none",
    target: "bun",
  });

  if (!workerBuild.success) {
    throw new Error(workerBuild.logs.map((log) => log.message).join("\n"));
  }

  const builtWorker = workerBuild.outputs[0]?.path;
  const finalWorkerPath = join(touchOutDir, "processor_worker.js");

  if (builtWorker && builtWorker !== finalWorkerPath) {
    await rename(builtWorker, finalWorkerPath);
  }

  await cp(hashVendorDir, join(touchOutDir, "hash_vendor"), {
    force: true,
    recursive: true,
  });
}
