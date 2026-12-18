/**
 * Production build for the local benchmark target.
 *
 * 1. `pnpm build` produces the published package in `dist/`, with `CI=true`
 *    as in the publish workflow (tsup compiles `process.env.NODE_ENV` from
 *    `CI`, and a local build would otherwise turn on development-only checks).
 *    A stamp records that build and the source it was built from, so
 *    `--skip-build` refuses any other `dist/`, or one built from other source.
 * 2. esbuild bundles `client.tsx` the way a host application would: minified,
 *    React in production mode, code splitting on, no source maps. Studio's
 *    modules come from `dist/`, never from the source tree.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

import { build, type Metafile, type Plugin } from "esbuild";

import type { BundleFile, BundleInfo } from "../types";
import type { HostAsset } from "./host";

export interface LocalBuild {
  assets: Map<string, HostAsset>;
  bundle: BundleInfo;
  distDir: string;
}

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/** Source entry points the client imports, and the dist file each maps to. */
export function getDistRedirects(repoRoot: string): Map<string, string> {
  return new Map([
    [resolve(repoRoot, "ui/index"), resolve(repoRoot, "dist/ui/index.js")],
    [resolve(repoRoot, "ui/index.css"), resolve(repoRoot, "dist/ui/index.css")],
    [
      resolve(repoRoot, "data/bff/index"),
      resolve(repoRoot, "dist/data/bff/index.js"),
    ],
    [
      resolve(repoRoot, "data/postgres-core/index"),
      resolve(repoRoot, "dist/data/postgres-core/index.js"),
    ],
  ]);
}

/**
 * What `pnpm build` may see from the caller's environment: enough to find and
 * run the tools, nothing that changes the output. Anything else (such as
 * `NODE_ENV`, which also changes how Tailwind compiles the CSS) stays out, as
 * in the publish workflow's clean environment.
 */
const BUILD_ENVIRONMENT = new Set(
  [
    "APPDATA",
    "COMSPEC",
    "COREPACK_HOME",
    "HOME",
    "HOMEDRIVE",
    "HOMEPATH",
    "LANG",
    "LC_ALL",
    "LOCALAPPDATA",
    "LOGNAME",
    "PATH",
    "PATHEXT",
    "PNPM_HOME",
    "SHELL",
    "SYSTEMROOT",
    "TEMP",
    "TERM",
    "TMP",
    "TMPDIR",
    "USER",
    "USERPROFILE",
    "WINDIR",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
  ].map((name) => name.toUpperCase()),
);

/**
 * The environment for `pnpm build`: `CI=true` as in the publish workflow, and
 * only the variables the build needs (`BUILD_ENVIRONMENT`).
 */
export function benchBuildEnvironment(
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};

  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && BUILD_ENVIRONMENT.has(name.toUpperCase())) {
      result[name] = value;
    }
  }

  return { ...result, CI: "true" };
}

/**
 * Identifies the source `pnpm build` compiles: the committed tree, uncommitted
 * changes (also to files marked --assume-unchanged or --skip-worktree) and new
 * files, all outside `bench/`, which the package does not contain. Undefined
 * outside a git checkout, where no build can be matched.
 */
export function captureBuildSourceState(repoRoot: string): string | undefined {
  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "buffer",
      maxBuffer: 512 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  const outsideBench = ["--", ".", ":(exclude)bench"];

  try {
    const hash = createHash("sha256");
    const tree = git(["ls-tree", "HEAD"])
      .toString("utf8")
      .split("\n")
      .filter((line) => !line.endsWith("\tbench"));
    hash.update(tree.join("\n"));
    hash.update(git(["diff", "HEAD", "--binary", ...outsideBench]));

    const untracked = git([
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      ...outsideBench,
    ])
      .toString("utf8")
      .split("\0")
      .filter(Boolean)
      .sort();

    for (const path of untracked) {
      hash.update(`\0${path}\0`);
      hash.update(readFileSync(resolve(repoRoot, path)));
    }

    // `git diff` leaves out edits to files marked --assume-unchanged (a
    // lowercase tag) or --skip-worktree ("S"), so hash what is on disk.
    const marked = git(["ls-files", "-v", "-z", ...outsideBench])
      .toString("utf8")
      .split("\0")
      .filter((entry) => /^([a-z]|S) /.test(entry))
      .map((entry) => entry.slice(2))
      .sort();

    for (const path of marked) {
      const file = resolve(repoRoot, path);

      hash.update(`\0marked\0${path}\0`);
      hash.update(existsSync(file) ? readFileSync(file) : "\0not on disk");
    }

    return hash.digest("hex");
  } catch {
    return undefined;
  }
}

interface BuildStamp {
  /** Every file under `dist/`: its path there and the SHA-256 of its bytes. */
  files: [path: string, sha256: string][];
  source?: string;
}

function buildStampPath(repoRoot: string): string {
  return resolve(repoRoot, "node_modules/.cache/studio-bench/build-stamp.json");
}

/**
 * Hashes every file under `dist/`, sorted by path, so an edited, added or
 * removed file changes the result. It hashes content, not size and time, so
 * an edit that keeps both still counts.
 */
async function hashDistFiles(repoRoot: string): Promise<BuildStamp["files"]> {
  const distDir = resolve(repoRoot, "dist");
  const files: BuildStamp["files"] = [];

  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = relative(distDir, path).split(sep).join("/");

      if (entry.isDirectory()) {
        await visit(path);
      } else if (entry.isFile()) {
        files.push([
          name,
          createHash("sha256")
            .update(await readFile(path))
            .digest("hex"),
        ]);
      } else {
        // `pnpm build` writes only files. Reading a named pipe would wait for
        // a writer, and a link could point anywhere.
        throw new Error(`dist/${name} is not a regular file`);
      }
    }
  }

  await visit(distDir);
  return files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Records the `dist/` that `buildPackage` just produced, and the source state
 * (from `captureBuildSourceState`) it was built from.
 */
export async function writeBenchBuildStamp(
  repoRoot: string,
  source: string | undefined,
): Promise<void> {
  const path = buildStampPath(repoRoot);
  const stamp: BuildStamp = { files: await hashDistFiles(repoRoot), source };
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(stamp));
}

/**
 * Fails unless `dist/` is the one `buildPackage` produced, from the source
 * that is checked out now, with no file edited, added or removed since. A
 * plain `pnpm build` compiles development-only checks into Studio, and a
 * build of another commit measures other code.
 */
export async function assertBenchBuild(
  repoRoot: string,
  source: string | undefined = captureBuildSourceState(repoRoot),
): Promise<void> {
  const [stamp, current] = await Promise.all([
    readFile(buildStampPath(repoRoot), "utf8").then(
      (text) => JSON.parse(text) as Partial<BuildStamp>,
      () => null,
    ),
    hashDistFiles(repoRoot).catch(() => null),
  ]);

  if (
    !stamp ||
    !current ||
    JSON.stringify(stamp.files) !== JSON.stringify(current) ||
    source === undefined ||
    stamp.source !== source
  ) {
    throw new Error(
      "dist/ was not built by the benchmark (pnpm build with CI=true) from the source checked out now, or was rebuilt since. Run without --skip-build.",
    );
  }
}

export interface BuildPackageOptions {
  /** The caller's environment; `benchBuildEnvironment` filters it. */
  env?: NodeJS.ProcessEnv;
  /** The source state to record; read from git by default. */
  source?: string;
  spawn?: typeof spawn;
}

export async function buildPackage(
  repoRoot: string,
  log: (line: string) => void,
  options: BuildPackageOptions = {},
): Promise<void> {
  // Read before building, so an edit made during the build makes the stamp
  // stale rather than claiming the edit was built.
  const source = options.source ?? captureBuildSourceState(repoRoot);
  log("building the package (pnpm build, CI=true as in the publish workflow)");
  await new Promise<void>((resolvePromise, reject) => {
    const child = (options.spawn ?? spawn)("pnpm", ["build"], {
      cwd: repoRoot,
      env: benchBuildEnvironment(options.env ?? process.env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) {
        resolvePromise();
      } else {
        reject(
          new Error(`pnpm build failed (${code}):\n${output.slice(-4000)}`),
        );
      }
    });
  });
  await writeBenchBuildStamp(repoRoot, source);
}

/**
 * Bundles the benchmark page in a fresh temporary folder, reads the files into
 * memory and deletes the folder, so two runs never share bundle files. They
 * do share the checkout's `dist/`: run one benchmark per checkout at a time.
 */
export async function bundleHostApp(options: {
  repoRoot: string;
}): Promise<LocalBuild> {
  const outDir = await mkdtemp(join(tmpdir(), "studio-bench-ui-"));

  try {
    return await bundleInto(outDir, options.repoRoot);
  } finally {
    await rm(outDir, { force: true, recursive: true });
  }
}

async function bundleInto(
  outDir: string,
  repoRoot: string,
): Promise<LocalBuild> {
  const distDir = resolve(repoRoot, "dist");
  const redirects = getDistRedirects(repoRoot);

  for (const target of redirects.values()) {
    await stat(target).catch(() => {
      throw new Error(
        `${relative(repoRoot, target)} is missing. Run without --skip-build.`,
      );
    });
  }

  const result = await build({
    absWorkingDir: repoRoot,
    bundle: true,
    chunkNames: "chunks/[name]-[hash]",
    define: { "process.env.NODE_ENV": '"production"' },
    entryNames: "app",
    entryPoints: [resolve(repoRoot, "bench/targets/local/client.tsx")],
    format: "esm",
    jsx: "automatic",
    legalComments: "none",
    loader: {
      ".png": "file",
      ".svg": "file",
      ".ttf": "file",
      ".woff": "file",
      ".woff2": "file",
    },
    logLevel: "silent",
    metafile: true,
    minify: true,
    outdir: outDir,
    platform: "browser",
    plugins: [redirectToDist(redirects)],
    sourcemap: false,
    splitting: true,
    target: "es2022",
    write: true,
  });

  assertBuiltFromDist(result.metafile, repoRoot);

  const assets = new Map<string, HostAsset>();
  const files: BundleFile[] = [];
  const initialPaths = getInitialOutputs(result.metafile, repoRoot);

  for (const outputPath of Object.keys(result.metafile.outputs)) {
    const absolutePath = resolve(repoRoot, outputPath);
    const requestPath = `/${relative(outDir, absolutePath).split("\\").join("/")}`;
    const body = await readFile(absolutePath);
    const extension = extname(absolutePath);

    assets.set(requestPath, {
      body,
      contentType: CONTENT_TYPES[extension] ?? "application/octet-stream",
    });

    if (extension === ".js" || extension === ".css") {
      files.push({
        brotliBytes: brotliCompressSync(body, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
        }).length,
        bytes: body.length,
        gzipBytes: gzipSync(body, { level: 9 }).length,
        initial: initialPaths.has(absolutePath),
        kind: extension === ".js" ? "js" : "css",
        path: requestPath,
      });
    }
  }

  const packageUiBytes = (await stat(resolve(distDir, "ui/index.js"))).size;

  return {
    assets,
    bundle: {
      files: files.sort((a, b) => a.path.localeCompare(b.path)),
      packageUiBytes,
    },
    distDir,
  };
}

function redirectToDist(redirects: Map<string, string>): Plugin {
  return {
    name: "studio-bench-redirect-to-dist",
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^\.\.?\// }, (args) => {
        const target = redirects.get(resolve(args.resolveDir, args.path));

        return target ? { path: target } : undefined;
      });
    },
  };
}

/**
 * Fails if any Studio source file ended up in the bundle. `paths` is the
 * platform's `node:path`; tests pass `win32` to check Windows paths.
 */
export function assertBuiltFromDist(
  metafile: Metafile,
  repoRoot: string,
  paths: { relative: typeof relative; resolve: typeof resolve } = {
    relative,
    resolve,
  },
): void {
  const sourceInputs = Object.keys(metafile.inputs).filter((input) => {
    const path = paths.relative(repoRoot, paths.resolve(repoRoot, input));

    // relative() returns backslashes on Windows.
    return /^(ui|data|lib)[\\/]/.test(path);
  });

  if (sourceInputs.length > 0) {
    throw new Error(
      `The benchmark bundle includes Studio source files instead of dist/: ${sourceInputs.slice(0, 5).join(", ")}`,
    );
  }
}

/** The entry file plus every chunk it imports statically, plus its CSS. */
function getInitialOutputs(metafile: Metafile, repoRoot: string): Set<string> {
  const outputs = metafile.outputs;
  const entry = Object.keys(outputs).find(
    (path) => outputs[path]?.entryPoint !== undefined,
  );
  const initial = new Set<string>();
  const queue = entry ? [entry] : [];

  while (queue.length > 0) {
    const path = queue.pop()!;
    const absolute = resolve(repoRoot, path);

    if (initial.has(absolute)) {
      continue;
    }

    initial.add(absolute);
    const output = outputs[path];

    if (output?.cssBundle) {
      initial.add(resolve(repoRoot, output.cssBundle));
    }

    for (const imported of output?.imports ?? []) {
      if (imported.kind === "import-statement") {
        queue.push(imported.path);
      }
    }
  }

  return initial;
}
