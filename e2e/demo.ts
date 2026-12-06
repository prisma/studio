/**
 * Starts a throwaway `pnpm demo:ppg` for real-browser tests.
 *
 * Tests use STUDIO_E2E_URL instead when it is set (e.g. a `main` build, to
 * show a test fails there). Each started demo gets its own free port and its
 * own ephemeral database.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";

export const DEMO_START_TIMEOUT_MS = 240_000;

export interface Demo {
  stop(): void;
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

/** Returns STUDIO_E2E_URL, or starts a demo on a free port. */
export async function getDemo(): Promise<Demo> {
  const existingUrl = process.env.STUDIO_E2E_URL;

  if (existingUrl) {
    return { stop() {}, url: existingUrl };
  }

  const port = await getFreePort();
  const child: ChildProcess = spawn("pnpm", ["demo:ppg"], {
    detached: true,
    env: { ...process.env, STUDIO_DEMO_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stop = () => {
    if (child.pid) {
      process.kill(-child.pid, "SIGTERM");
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
  });

  return { stop, url };
}
