/**
 * A table an e2e run makes for itself in the demo database. A run only ever
 * clears or drops a table it created, so pointing the tests at a database
 * that already has a table of the same name never touches that table.
 */
export interface OwnTable {
  /** Creates the table; rejects, rather than reusing it, if the name is taken. */
  create(columns: string): Promise<void>;
  /** Drops the table, but only if this run created it. */
  drop(): Promise<void>;
  /** Whether this run created the table. */
  readonly isCreated: boolean;
  readonly name: string;
}

export function ownTable(
  runSql: (sql: string) => Promise<unknown>,
  name: string,
): OwnTable {
  let isCreated = false;

  return {
    async create(columns) {
      await runSql(`create table public.${name} (${columns})`);
      isCreated = true;
    },
    async drop() {
      if (!isCreated) {
        return;
      }

      await runSql(`drop table if exists public.${name}`).catch(() => {});
    },
    get isCreated() {
      return isCreated;
    },
    name,
  };
}
