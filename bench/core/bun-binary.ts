import { spawnSync } from "node:child_process";

/**
 * The path of the Bun binary that `bun` on `env.PATH` runs, or `undefined`
 * when there is none. `bun` can be a launcher that starts Bun as a child
 * process instead of replacing itself with it, such as a version manager's
 * shim or a Node.js or shell wrapper. Ctrl-C then ends the launcher with the
 * signal while Bun is still cleaning up, so tests of what Bun does on Ctrl-C
 * start this binary directly.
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
