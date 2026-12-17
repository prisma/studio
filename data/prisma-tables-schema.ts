export const PRISMA_TABLES_SCHEMA = "prisma";
export const LEGACY_PRISMA_TABLES_SCHEMA = "prisma_contract";

/** Schemas that can hold Prisma's own tables, most recent name first. */
export const PRISMA_TABLES_SCHEMAS = [
  PRISMA_TABLES_SCHEMA,
  LEGACY_PRISMA_TABLES_SCHEMA,
] as const;

export type PrismaTablesSchema = (typeof PRISMA_TABLES_SCHEMAS)[number];

/**
 * Columns of Prisma's `ledger` that Studio reads and that an application's
 * own table named `ledger` is unlikely to have.
 */
export const PRISMA_LEDGER_COLUMNS = [
  "migration_hash",
  "destination_core_hash",
] as const;

/**
 * Picks the first schema whose `ledger` table has Prisma's ledger columns.
 * `ledgerColumns` returns the column names of a schema's `ledger` table, or
 * `null` when the schema has no such table.
 */
export function choosePrismaTablesSchema(
  ledgerColumns: (schema: PrismaTablesSchema) => ReadonlySet<string> | null,
): PrismaTablesSchema | null {
  return (
    PRISMA_TABLES_SCHEMAS.find((schema) => {
      const columns = ledgerColumns(schema);
      return (
        columns !== null &&
        PRISMA_LEDGER_COLUMNS.every((column) => columns.has(column))
      );
    }) ?? null
  );
}

/** The application's contract space. */
export const APP_CONTRACT_SPACE = "app";

/**
 * The Prisma contract space's own migrations, which Studio does not list:
 * they are not the project's, and their contracts are never stored.
 */
export const PRISMA_CONTRACT_SPACE = "_prisma";

export function ledgerQuery(schema: PrismaTablesSchema): string {
  return `
  select
    l."id", l."space", l."migration_name", l."migration_hash",
    l."origin_core_hash", l."destination_core_hash",
    l."operations", l."created_at",
    cb."contract_json" as "contract_json_before",
    ca."contract_json" as "contract_json_after"
  from "${schema}"."ledger" l
  left join "${schema}"."contract" cb on cb."core_hash" = l."origin_core_hash"
  left join "${schema}"."contract" ca on ca."core_hash" = l."destination_core_hash"
  where l."space" is distinct from '${PRISMA_CONTRACT_SPACE}'
  order by l."id" asc
`;
}

/**
 * Fallback for databases bootstrapped before the content-addressed
 * `contract` store existed: the ledger alone still renders the list.
 */
export function ledgerQueryWithoutContract(schema: PrismaTablesSchema): string {
  return `
  select
    "id", "space", "migration_name", "migration_hash",
    "origin_core_hash", "destination_core_hash",
    "operations", "created_at"
  from "${schema}"."ledger"
  where "space" is distinct from '${PRISMA_CONTRACT_SPACE}'
  order by "id" asc
`;
}

/**
 * Cheap navigation-visibility probe: one EXISTS instead of fetching the
 * full ledger (whose contract snapshots can be megabytes of jsonb).
 */
export function ledgerProbeQuery(schema: PrismaTablesSchema): string {
  return `select exists (select 1 from "${schema}"."ledger" where "space" is distinct from '${PRISMA_CONTRACT_SPACE}') as "has_rows"`;
}
