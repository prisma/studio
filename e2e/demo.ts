/**
 * Starts `pnpm demo:ppg` (or another demo script, such as `demo:sqlite`) on a
 * free port for real-browser tests.
 *
 * Set STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that
 * is already running instead, for example a `main` build to show a test fails
 * there.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";

export const DEMO_START_TIMEOUT_MS = 240_000;

export interface RunningDemo {
  stop: () => void;
  url: string;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") {
          resolve(address.port);
        } else {
          reject(new Error("Could not find a free port"));
        }
      });
    });
  });
}

/**
 * Starts a demo with extra environment variables, e.g.
 * `STUDIO_DEMO_DATABASE_LABEL`. `script` picks the package script to run
 * (default `demo:ppg`).
 */
export async function startDemo(
  env: Record<string, string> = {},
  options: { script?: string } = {},
): Promise<RunningDemo> {
  const { script = "demo:ppg" } = options;
  const port = await getFreePort();
  const child: ChildProcess = spawn("pnpm", [script], {
    detached: true,
    env: { ...process.env, ...env, STUDIO_DEMO_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stop = () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // Already gone; the reason it exited is in the startup error.
      }
    }
  };

  const url = await new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error(`Demo did not start in time:\n${output}`));
    }, DEMO_START_TIMEOUT_MS);
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      const match = /Studio demo running at (http:\/\/\S+)/.exec(output);

      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };

    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Demo exited early (${code}):\n${output}`));
    });
  }).catch((error: unknown) => {
    stop();
    throw error;
  });

  return { stop, url };
}
