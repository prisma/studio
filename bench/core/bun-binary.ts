import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * The path of the Bun binary that `bun` on `env.PATH` runs, or `undefined`
 * when there is none. `bun` can be a launcher that runs Bun as a child
 * process instead of replacing itself with it, such as a version manager's
 * shim or a Node.js or shell script. Ctrl-C reaches the launcher too, and
 * some launchers then end with the signal instead of Bun's exit code, so
 * tests of what Bun does on Ctrl-C start this binary directly.
 */
export function findBunBinary(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const result = spawnSync(
    "bun",
    ["-e", "process.stdout.write(process.execPath)"],
    { encoding: "utf8", env },
  );

  return result.status === 0 && result.stdout !== ""
    ? result.stdout
    : undefined;
}

/**
 * Writes `bun` into `folder`: a launcher that runs `binary` as a child
 * process, as a Node.js script does. Ctrl-C ends it at once with the
 * signal, while Bun is still running. Returns the path of a file the
 * launcher creates each time it runs, so a test can check it was on the
 * PATH and could run.
 */
export async function writeBunLauncher(
  folder: string,
  binary: string,
): Promise<string> {
  const script = path.join(folder, "bun-launcher.cjs");
  const marker = path.join(folder, "launcher-ran");
  await writeFile(
    script,
    [
      'const { spawnSync } = require("node:child_process");',
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "");`,
      `const run = spawnSync(${JSON.stringify(binary)}, process.argv.slice(2), { stdio: "inherit" });`,
      "process.exit(run.status ?? 1);",
      "",
    ].join("\n"),
  );
  // Through /bin/sh, not a #! line naming Node: a #! line can't hold a
  // path with spaces, such as fnm's folder in "Application Support".
  await writeFile(
    path.join(folder, "bun"),
    `#!/bin/sh\nexec ${quoteForShell(process.execPath)} ${quoteForShell(script)} "$@"\n`,
    { mode: 0o755 },
  );

  return marker;
}

function quoteForShell(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
