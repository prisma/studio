import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  type DuckDBConnection,
  type DuckDBInstance,
  isBenchDependencyInstalled,
  loadDuckDB,
} from "../core/bench-dependencies";
import { installTpchExtension } from "./tpch";

describe.skipIf(!isBenchDependencyInstalled("@duckdb/node-api"))(
  "installing DuckDB's tpch extension",
  () => {
    const cleanups: Array<() => Promise<void>> = [];

    afterEach(async () => {
      for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
      }
    });

    /**
     * A DuckDB with an empty extension folder that downloads from
     * `repository`, and where it keeps the tpch extension.
     */
    async function openDuckDB(repository: string): Promise<{
      duckdb: DuckDBConnection;
      extensionDirectory: string;
      extensionFolder: string;
    }> {
      const extensionDirectory = await mkdtemp(
        path.join(os.tmpdir(), "studio-bench-duckdb-extensions-"),
      );
      cleanups.push(async () => {
        await chmod(extensionDirectory, 0o700);
        await rm(extensionDirectory, { force: true, recursive: true });
      });
      const { DuckDBInstance } = await loadDuckDB();
      const instance: DuckDBInstance = await DuckDBInstance.create(":memory:", {
        autoinstall_known_extensions: "false",
        autoload_known_extensions: "false",
        custom_extension_repository: repository,
        extension_directory: extensionDirectory,
      });
      cleanups.push(() => Promise.resolve(instance.closeSync()));
      const duckdb = await instance.connect();
      cleanups.push(() => Promise.resolve(duckdb.closeSync()));
      const [target] = (
        await duckdb.runAndReadAll(
          "select (select library_version from pragma_version()) as version, (select platform from pragma_platform()) as platform",
        )
      ).getRowObjectsJson() as Array<{ version: string; platform: string }>;

      return {
        duckdb,
        extensionDirectory,
        extensionFolder: path.join(
          extensionDirectory,
          target!.version,
          target!.platform,
        ),
      };
    }

    /**
     * A repository on a local port nothing listens on: one the system just
     * handed out and freed. DuckDB's download from it fails at once.
     */
    async function closedRepository(): Promise<string> {
      const server = net.createServer();
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const { port } = server.address() as net.AddressInfo;
      await new Promise<void>((resolve) => server.close(() => resolve()));

      return `http://127.0.0.1:${port}`;
    }

    async function installError(
      duckdb: DuckDBConnection,
      log: (line: string) => void = () => {},
    ): Promise<Error | undefined> {
      return await installTpchExtension(duckdb, log).then(
        () => undefined,
        (reason: unknown) => reason as Error,
      );
    }

    it("names the repository DuckDB tried, and gives a command to install the extension by hand, when the download fails", async () => {
      const repository = await closedRepository();
      const { duckdb, extensionFolder } = await openDuckDB(repository);
      const file = path.join(extensionFolder, "tpch.duckdb_extension");
      const target = path.relative(
        path.dirname(path.dirname(extensionFolder)),
        extensionFolder,
      );

      const lines = (await installError(duckdb))?.message.split("\n");

      expect(lines?.slice(0, 4)).toEqual([
        "Could not install DuckDB's tpch extension, which generates the TPC-H data.",
        `DuckDB downloads it from ${repository} over plain HTTP, not HTTPS, so it needs HTTP access to that host.`,
        "Without that access, download it over HTTPS and save it where DuckDB looks for it. DuckDB checks its signature when it loads it:",
        `  mkdir -p '${extensionFolder}' && curl -fsSL -o '${file}.gz' '${repository.replace("http:", "https:")}/${target}/tpch.duckdb_extension.gz' && gunzip -f '${file}.gz'`,
      ]);
      expect(lines?.[4]).toMatch(
        new RegExp(
          `^DuckDB's error: .*Failed to download extension "tpch" at URL "${repository}/`,
        ),
      );
      expect(lines).toHaveLength(5);
    });

    // Root writes into a read-only folder, and Windows ignores its mode.
    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
      "doesn't blame HTTP when the install fails for another reason",
      async () => {
        const { duckdb, extensionDirectory } = await openDuckDB(
          await closedRepository(),
        );
        // DuckDB can't create its folders in a read-only extension folder.
        await chmod(extensionDirectory, 0o500);

        const lines = (await installError(duckdb))?.message.split("\n");

        expect(lines?.[0]).toBe(
          "Could not install DuckDB's tpch extension, which generates the TPC-H data.",
        );
        expect(lines?.[1]).toMatch(/^DuckDB's error: /);
        expect(lines).toHaveLength(2);
      },
    );

    it("says before downloading that it downloads over plain HTTP", async () => {
      const { duckdb } = await openDuckDB(await closedRepository());
      const logged: string[] = [];

      await installError(duckdb, (line) => logged.push(line));

      expect(logged).toEqual([
        "Downloading DuckDB's tpch extension over plain HTTP. Without HTTP access, DuckDB can take minutes to give up.",
      ]);
    });

    it("neither downloads nor logs when the extension is already installed", async () => {
      const { duckdb, extensionFolder } = await openDuckDB(
        await closedRepository(),
      );
      await mkdir(extensionFolder, { recursive: true });
      await writeFile(path.join(extensionFolder, "tpch.duckdb_extension"), "");
      const logged: string[] = [];

      expect(await installError(duckdb, (line) => logged.push(line))).toBe(
        undefined,
      );
      expect(logged).toEqual([]);
    });
  },
);
