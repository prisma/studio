import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { readRecordedSchema } from "./migrations";
import { createPGLiteExecutor } from "./pglite";
import {
  ledgerProbeQuery,
  ledgerQuery,
  ledgerQueryWithoutContract,
  LEGACY_PRISMA_TABLES_SCHEMA,
  PRISMA_TABLES_SCHEMA,
  PRISMA_TABLES_SCHEMAS,
  type PrismaTablesSchema,
} from "./prisma-tables-schema";

const OLD_CONTRACT = { domain: { namespaces: { public: { models: {} } } } };
const CURRENT_CONTRACT = {
  domain: { namespaces: { public: { models: { User: {} } } } },
};

async function createPrismaTables(
  db: PGlite,
  schema: PrismaTablesSchema,
  currentCoreHash: string,
) {
  await db.exec(`create schema "${schema}";
    create table "${schema}".ledger (id bigint primary key, space text, migration_name text, migration_hash text, origin_core_hash text, destination_core_hash text, operations jsonb, created_at timestamptz);
    create table "${schema}".contract (core_hash text primary key, contract_json jsonb);
    insert into "${schema}".contract values ('old', '${JSON.stringify(OLD_CONTRACT)}');
    insert into "${schema}".ledger (id, space, destination_core_hash, created_at) values (1, 'app', 'old', now()), (2, 'app', '${currentCoreHash}', now()), (3, 'auth', 'old', now()), (4, '_prisma', 'prisma-own', now());`);
}

describe.each(PRISMA_TABLES_SCHEMAS)(
  "Prisma's tables in the %s schema",
  (schema) => {
    it("reads the latest app destination without falling back to an older stored contract", async () => {
      const db = new PGlite();
      try {
        await createPrismaTables(db, schema, "current");
        const executor = createPGLiteExecutor(db);
        expect(await readRecordedSchema(executor)).toMatchObject([
          null,
          { status: "missing-snapshot", coreHash: "current", contract: null },
        ]);
        await db.query(`insert into "${schema}".contract values ($1, $2)`, [
          "current",
          CURRENT_CONTRACT,
        ]);
        expect(await readRecordedSchema(executor)).toMatchObject([
          null,
          {
            status: "available",
            coreHash: "current",
            contract: CURRENT_CONTRACT,
          },
        ]);
      } finally {
        await db.close();
      }
    });

    it("leaves out the Prisma contract space's migrations, and finds no history when only they are recorded", async () => {
      const db = new PGlite();
      try {
        await createPrismaTables(db, schema, "current");
        for (const sql of [
          ledgerQuery(schema),
          ledgerQueryWithoutContract(schema),
        ]) {
          const { rows } = await db.query<{ space: string }>(sql);
          expect(rows.map((row) => row.space)).toEqual(["app", "app", "auth"]);
        }
        await db.exec(
          `delete from "${schema}".ledger where space <> '_prisma'`,
        );
        expect((await db.query(ledgerProbeQuery(schema))).rows).toEqual([
          { has_rows: false },
        ]);
        expect(
          await readRecordedSchema(createPGLiteExecutor(db)),
        ).toMatchObject([null, { status: "empty" }]);
      } finally {
        await db.close();
      }
    });

    it("reports an empty ledger without a contract table until an app migration is recorded", async () => {
      const db = new PGlite();
      try {
        await db.exec(`create schema "${schema}";
          create table "${schema}".ledger (id bigint primary key, space text, migration_name text, migration_hash text, origin_core_hash text, destination_core_hash text, operations jsonb, created_at timestamptz);
          insert into "${schema}".ledger (id, space, destination_core_hash, created_at) values (1, '_prisma', 'prisma-own', now()), (2, 'auth', 'ext', now());`);
        const executor = createPGLiteExecutor(db);
        expect(await readRecordedSchema(executor)).toMatchObject([
          null,
          { status: "empty" },
        ]);
        await db.exec(
          `insert into "${schema}".ledger (id, space, destination_core_hash, created_at) values (3, 'app', 'current', now())`,
        );
        expect(await readRecordedSchema(executor)).toMatchObject([
          null,
          { status: "no-contract-store", coreHash: "current" },
        ]);
      } finally {
        await db.close();
      }
    });

    it("probes for rows and reads the ledger with and without the contract store", async () => {
      const db = new PGlite();
      try {
        await createPrismaTables(db, schema, "current");
        const probe = await db.query(ledgerProbeQuery(schema));
        const withContract = await db.query<{ contract_json_after: unknown }>(
          ledgerQuery(schema),
        );
        const withoutContract = await db.query(
          ledgerQueryWithoutContract(schema),
        );
        expect(probe.rows).toEqual([{ has_rows: true }]);
        expect(withContract.rows.map((row) => row.contract_json_after)).toEqual(
          [OLD_CONTRACT, null, OLD_CONTRACT],
        );
        expect(withoutContract.rows).toHaveLength(3);
      } finally {
        await db.close();
      }
    });
  },
);

it("reads from prisma when both prisma and prisma_contract hold Prisma's tables", async () => {
  const db = new PGlite();
  try {
    await createPrismaTables(db, LEGACY_PRISMA_TABLES_SCHEMA, "legacy");
    await createPrismaTables(db, PRISMA_TABLES_SCHEMA, "renamed");
    expect(await readRecordedSchema(createPGLiteExecutor(db))).toMatchObject([
      null,
      { coreHash: "renamed" },
    ]);
  } finally {
    await db.close();
  }
});

it("does not treat an application's own prisma schema without a ledger as Prisma's", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema "${PRISMA_TABLES_SCHEMA}";
      create table "${PRISMA_TABLES_SCHEMA}".contract (id int primary key);`);
    const executor = createPGLiteExecutor(db);
    expect(await readRecordedSchema(executor)).toMatchObject([
      null,
      { status: "no-ledger" },
    ]);
    await createPrismaTables(db, LEGACY_PRISMA_TABLES_SCHEMA, "legacy");
    expect(await readRecordedSchema(executor)).toMatchObject([
      null,
      { coreHash: "legacy" },
    ]);
  } finally {
    await db.close();
  }
});

it("reads Prisma's tables from the schema named prisma", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema prisma;
      create table prisma.ledger (id bigint primary key, space text, migration_name text, migration_hash text, origin_core_hash text, destination_core_hash text, operations jsonb, created_at timestamptz);
      create table prisma.contract (core_hash text primary key, contract_json jsonb);
      insert into prisma.contract values ('current', '{"domain":{"namespaces":{}}}');
      insert into prisma.ledger (id, space, destination_core_hash, created_at) values (1, 'app', 'current', now());`);
    expect(await readRecordedSchema(createPGLiteExecutor(db))).toMatchObject([
      null,
      { status: "available", coreHash: "current" },
    ]);
  } finally {
    await db.close();
  }
});

it("falls back to prisma_contract when the role may not use an application's own prisma schema", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema "${PRISMA_TABLES_SCHEMA}";
      create table "${PRISMA_TABLES_SCHEMA}".accounts (id int primary key);`);
    await createPrismaTables(db, LEGACY_PRISMA_TABLES_SCHEMA, "legacy");
    await db.exec(`create role studio_reader;
      grant usage on schema "${LEGACY_PRISMA_TABLES_SCHEMA}" to studio_reader;
      grant select on all tables in schema "${LEGACY_PRISMA_TABLES_SCHEMA}" to studio_reader;
      set role studio_reader;`);
    expect(await readRecordedSchema(createPGLiteExecutor(db))).toMatchObject([
      null,
      { coreHash: "legacy" },
    ]);
  } finally {
    await db.close();
  }
});

it("falls back to prisma_contract when an application's own prisma.ledger lacks Prisma's ledger columns", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema "${PRISMA_TABLES_SCHEMA}";
      create table "${PRISMA_TABLES_SCHEMA}".ledger (id int primary key, amount numeric);
      create table "${PRISMA_TABLES_SCHEMA}".contract (id int primary key);
      insert into "${PRISMA_TABLES_SCHEMA}".ledger values (1, 10);`);
    await createPrismaTables(db, LEGACY_PRISMA_TABLES_SCHEMA, "legacy");
    expect(await readRecordedSchema(createPGLiteExecutor(db))).toMatchObject([
      null,
      { coreHash: "legacy" },
    ]);
  } finally {
    await db.close();
  }
});

it("counts views as Prisma's tables, as introspection does", async () => {
  const db = new PGlite();
  try {
    await createPrismaTables(db, LEGACY_PRISMA_TABLES_SCHEMA, "legacy");
    await db.exec(`create schema stored;
      create table stored.ledger as select * from "${LEGACY_PRISMA_TABLES_SCHEMA}".ledger;
      update stored.ledger set destination_core_hash = 'viewed' where id = 2;
      create schema "${PRISMA_TABLES_SCHEMA}";
      create view "${PRISMA_TABLES_SCHEMA}".ledger as select * from stored.ledger;
      create view "${PRISMA_TABLES_SCHEMA}".contract as select * from "${LEGACY_PRISMA_TABLES_SCHEMA}".contract;`);
    expect(await readRecordedSchema(createPGLiteExecutor(db))).toMatchObject([
      null,
      { coreHash: "viewed" },
    ]);
  } finally {
    await db.close();
  }
});
