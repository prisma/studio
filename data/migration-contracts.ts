import type { StudioMigration } from "./migrations";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A contract Studio can read: an object with `domain.namespaces`, the
 * structure the schema diff reads models and enums from. A readable contract
 * may have no models.
 */
export function isReadableContract(value: unknown): value is Record<
  string,
  unknown
> & {
  domain: { namespaces: Record<string, unknown> };
} {
  return (
    isRecord(value) &&
    isRecord(value.domain) &&
    isRecord(value.domain.namespaces)
  );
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
