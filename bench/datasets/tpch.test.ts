import { mkdtemp, rm } from "node:fs/promises";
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

    /** A DuckDB with an empty extension folder and `repository` to download from. */
    async function openDuckDB(repository: string): Promise<{
      duckdb: DuckDBConnection;
      extensionDirectory: string;
    }> {
      const extensionDirectory = await mkdtemp(
        path.join(os.tmpdir(), "studio-bench-duckdb-extensions-"),
      );
      cleanups.push(() =>
        rm(extensionDirectory, { force: true, recursive: true }),
      );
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

      return { duckdb, extensionDirectory };
    }

    it("names the repository, and how to install the extension by hand, when the download fails", async () => {
      // Nothing listens on port 9 (discard), so the download fails at once.
      const { duckdb, extensionDirectory } =
        await openDuckDB("http://127.0.0.1:9");

      const error = await installTpchExtension(duckdb).then(
        () => undefined,
        (reason: unknown) => reason as Error,
      );

      expect(error?.message).toMatch(
        new RegExp(
          [
            "^Could not install DuckDB's tpch extension, which generates the TPC-H data\\.",
            "DuckDB downloads it from http://127\\.0\\.0\\.1:9 over plain HTTP, not HTTPS, so it needs HTTP access to that host\\.",
            "Without that access, download https://127\\.0\\.0\\.1:9/(v[^/]+)/([a-z0-9_]+)/tpch\\.duckdb_extension\\.gz over HTTPS, unzip it, and save it as (.+)\\. DuckDB checks its signature when it loads it\\.",
            "DuckDB's error: [^\\n]+$",
          ].join("\\n"),
        ),
      );
      const [, version, platform, savedAs] =
        /\/(v[^/]+)\/([a-z0-9_]+)\/tpch\.duckdb_extension\.gz over HTTPS, unzip it, and save it as (.+)\. DuckDB checks/.exec(
          error!.message,
        )!;
      expect(savedAs).toBe(
        path.join(
          extensionDirectory,
          version!,
          platform!,
          "tpch.duckdb_extension",
        ),
      );
    });
  },
);
