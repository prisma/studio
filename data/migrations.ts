import type { ExecuteOptions, Executor } from "./executor";
import {
  choosePrismaTablesSchema,
  PRISMA_LEDGER_COLUMNS,
  PRISMA_TABLES_SCHEMAS,
  type PrismaTablesSchema,
} from "./prisma-tables-schema";
import type { Either } from "./type-utils";

export interface StudioMigrationOperationStep {
  sql: string;
}

export interface StudioMigrationOperation {
  id: string;
  label: string;
  operationClass: string;
  statements: string[];
}

export interface StudioMigration {
  id: number;
  space: string;
  /** Migration directory name; empty for synthesised (db init/update) applies. */
  name: string;
  displayName: string;
  hash: string;
  /** Origin core hash; `null` for a baseline. */
  fromHash: string | null;
  toHash: string;
  appliedAt: Date | null;
  operations: StudioMigrationOperation[];
  /** The origin's contract; `null` when it is missing or unreadable. */
  contractBefore: unknown;
  /** The destination's contract; `null` when it is missing or unreadable. */
  contractAfter: unknown;
  isDestructive: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonish(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }

  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * The ledger records "no origin" (a baseline) as SQL null, `''` (`db init`,
 * `db update`), `'empty'` (`db migrate`) or `'sha256:empty'` (builds before
 * Prisma ORM 8.0.0-rc.1).
 */
const BASELINE_ORIGINS = new Set(["", "empty", "sha256:empty"]);

function parseOrigin(value: unknown): string | null {
  return typeof value === "string" && !BASELINE_ORIGINS.has(value)
    ? value
    : null;
}

/**
 * A stored contract Studio can read: an object with `domain.namespaces`, the
 * structure the schema diff reads models and enums from. A readable contract
 * may have no models.
 */
function isReadableContract(value: unknown): boolean {
  return (
    isRecord(value) &&
    isRecord(value.domain) &&
    isRecord(value.domain.namespaces)
  );
}

function parseContract(value: unknown): unknown {
  const parsed = parseJsonish(value);
  return isReadableContract(parsed) ? parsed : null;
}

/**
 * Whether a migration's schema change can be drawn: its destination contract
 * is available, and so is its origin's unless it is a baseline.
 */
export function canShowSchemaChange(
  migration: Pick<
    StudioMigration,
    "fromHash" | "contractBefore" | "contractAfter"
  >,
): boolean {
  return (
    migration.contractAfter != null &&
    (migration.fromHash === null || migration.contractBefore != null)
  );
}

function toDisplayName(migrationName: string): string {
  if (migrationName.length === 0) {
    return "Schema sync";
  }

  const slug = migrationName.replace(/^\d{8}T\d{4}_/, "");

  return slug.length > 0 ? slug.replace(/_/g, " ") : migrationName;
}

function parseOperations(value: unknown): StudioMigrationOperation[] {
  const parsed = parseJsonish(value);

  if (!Array.isArray(parsed)) {
    return [];
  }

  const operations: StudioMigrationOperation[] = [];

  for (const operation of parsed) {
    if (!isRecord(operation)) {
      continue;
    }

    const statements: string[] = [];

    if (Array.isArray(operation.execute)) {
      for (const step of operation.execute) {
        if (isRecord(step) && typeof step.sql === "string") {
          statements.push(step.sql);
        }
      }
    }

    operations.push({
      id: typeof operation.id === "string" ? operation.id : "",
      label: typeof operation.label === "string" ? operation.label : "",
      operationClass:
        typeof operation.operationClass === "string"
          ? operation.operationClass
          : "additive",
      statements,
    });
  }

  return operations;
}

function parseAppliedAt(value: unknown): Date | null {
  if (value instanceof Date) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = new Date(value);

    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  return null;
}

export function parseLedgerRows(
  rows: Record<string, unknown>[],
): StudioMigration[] {
  const migrations: StudioMigration[] = [];

  for (const row of rows) {
    const idValue = row.id;
    const id =
      typeof idValue === "number"
        ? idValue
        : typeof idValue === "string" || typeof idValue === "bigint"
          ? Number(idValue)
          : Number.NaN;

    if (!Number.isFinite(id)) {
      continue;
    }

    const name =
      typeof row.migration_name === "string" ? row.migration_name : "";
    const operations = parseOperations(row.operations);

    migrations.push({
      id,
      space: typeof row.space === "string" ? row.space : "app",
      name,
      displayName: toDisplayName(name),
      hash: typeof row.migration_hash === "string" ? row.migration_hash : "",
      fromHash: parseOrigin(row.origin_core_hash),
      toHash:
        typeof row.destination_core_hash === "string"
          ? row.destination_core_hash
          : "",
      appliedAt: parseAppliedAt(row.created_at),
      operations,
      contractBefore: parseContract(row.contract_json_before),
      contractAfter: parseContract(row.contract_json_after),
      isDestructive: operations.some(
        (operation) => operation.operationClass === "destructive",
      ),
    });
  }

  migrations.sort((left, right) => left.id - right.id);

  return migrations;
}

export interface RecordedSchema {
  /**
   * - `available`: the newest `app` migration's destination contract is stored and readable.
   * - `no-ledger`: the database has no Prisma ledger.
   * - `empty`: the ledger has no `app` migration.
   * - `no-contract-store`: the ledger has an `app` migration but the database has no contract table.
   * - `missing-snapshot`: the newest `app` migration's destination contract is missing or unreadable.
   */
  status:
    | "available"
    | "no-ledger"
    | "no-contract-store"
    | "empty"
    | "missing-snapshot";
  contract: unknown;
  coreHash: string | null;
  appliedAt: Date | null;
}

const PRISMA_TABLES_QUERY = `select n.nspname as schema_name, c.relname as table_name, a.attname as column_name
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  left join pg_catalog.pg_attribute a on a.attrelid = c.oid
    and c.relname = 'ledger'
    and a.attnum > 0
    and not a.attisdropped
    and a.attname in (${PRISMA_LEDGER_COLUMNS.map((column) => `'${column}'`).join(", ")})
  where n.nspname in (${PRISMA_TABLES_SCHEMAS.map((schema) => `'${schema}'`).join(", ")})
    and c.relname in ('ledger', 'contract')
    and c.relkind in ('r', 'v')`;

interface ProbedPrismaTables {
  ledgerColumns: Set<string> | null;
  hasContract: boolean;
}

function probedPrismaTables(
  rows: Record<string, unknown>[],
): Map<unknown, ProbedPrismaTables> {
  const bySchema = new Map<unknown, ProbedPrismaTables>();
  for (const row of rows) {
    const probed = bySchema.get(row.schema_name) ?? {
      ledgerColumns: null,
      hasContract: false,
    };
    if (row.table_name === "contract") probed.hasContract = true;
    if (row.table_name === "ledger") {
      probed.ledgerColumns ??= new Set();
      if (typeof row.column_name === "string")
        probed.ledgerColumns.add(row.column_name);
    }
    bySchema.set(row.schema_name, probed);
  }
  return bySchema;
}

function currentAppContractQuery(
  schema: PrismaTablesSchema,
  hasContract: boolean,
): string {
  return hasContract
    ? `select l."id", l."space", l."destination_core_hash",
  l."created_at", c."contract_json" as "contract_json_after"
  from "${schema}"."ledger" l
  left join "${schema}"."contract" c on c."core_hash" = l."destination_core_hash"
  where l."space" = 'app'
  order by l."id" desc limit 1`
    : `select l."id", l."space", l."destination_core_hash", l."created_at"
  from "${schema}"."ledger" l
  where l."space" = 'app'
  order by l."id" desc limit 1`;
}

/** Reads the latest applied PostgreSQL app snapshot; never uses an older contract. */
export async function readRecordedSchema(
  executor: Executor,
  options?: ExecuteOptions,
): Promise<Either<Error, RecordedSchema>> {
  const [probeError, tables] = await executor.execute<Record<string, unknown>>(
    { sql: PRISMA_TABLES_QUERY, parameters: [] },
    options,
  );
  if (probeError) return [probeError];
  const empty: RecordedSchema = {
    status: "no-ledger",
    contract: null,
    coreHash: null,
    appliedAt: null,
  };
  const probed = probedPrismaTables(tables);
  const schema = choosePrismaTablesSchema(
    (candidate) => probed.get(candidate)?.ledgerColumns ?? null,
  );
  if (schema === null) return [null, empty];
  const hasContract = probed.get(schema)?.hasContract === true;
  const [ledgerError, rows] = await executor.execute<Record<string, unknown>>(
    { sql: currentAppContractQuery(schema, hasContract), parameters: [] },
    options,
  );
  if (ledgerError) return [ledgerError];
  const latest = parseLedgerRows(rows)[0];
  if (!latest) return [null, { ...empty, status: "empty" }];
  const found = {
    contract: latest.contractAfter,
    coreHash: latest.toHash,
    appliedAt: latest.appliedAt,
  };
  if (!hasContract)
    return [null, { ...found, status: "no-contract-store" }];
  return [
    null,
    {
      ...found,
      status: latest.contractAfter == null ? "missing-snapshot" : "available",
    },
  ];
}

export interface SchemaComparison {
  status: "available" | "unavailable";
  title: string;
  fromLabel: string;
  toLabel: string;
  before: unknown;
  after: unknown;
  message?: string;
  mode: "schema" | "diff";
}
