/**
 * The e2e runs' own-table helper must never drop a table it didn't create.
 * Runs without a demo: the SQL runner here only records what it is sent.
 */
import { describe, expect, it } from "vitest";

import { ownTable } from "./own-table";

function recordingRunner(options: { failCreate?: boolean } = {}) {
  const sent: string[] = [];

  return {
    runSql(sql: string) {
      sent.push(sql);

      if (options.failCreate && sql.startsWith("create table")) {
        return Promise.reject(new Error('relation "taken" already exists'));
      }

      return Promise.resolve([]);
    },
    sent,
  };
}

describe("ownTable", () => {
  it("never drops a table of the same name that it didn't create", async () => {
    // The name is taken: another table with its own rows already has it.
    const runner = recordingRunner({ failCreate: true });
    const table = ownTable((sql) => runner.runSql(sql), "taken");

    await expect(table.create("id integer primary key")).rejects.toThrow(
      "already exists",
    );
    await table.drop();

    expect(table.isCreated).toBe(false);
    expect(runner.sent).toEqual([
      "create table public.taken (id integer primary key)",
    ]);
  });

  it("drops the table it created", async () => {
    const runner = recordingRunner();
    const table = ownTable((sql) => runner.runSql(sql), "mine");

    await table.create("id integer primary key");
    await table.drop();

    expect(table.isCreated).toBe(true);
    expect(runner.sent).toEqual([
      "create table public.mine (id integer primary key)",
      "drop table if exists public.mine",
    ]);
  });
});
