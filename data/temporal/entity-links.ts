import type { AdapterIntrospectResult, Column, Table } from "../adapter";
import { joinPayloadPath } from "./history-search";

export interface CorrelatedDatabaseEntity {
  column: string;
  /** Canonical payload path encoded with `joinPayloadPath`, if matched inside a payload. */
  jsonPath?: string;
  operator: "=";
  schema: string;
  source: string;
  table: string;
  value: string;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTEGER_RE = /^-?\d+$/;
const INVARIANT_S_SINGULAR_RE =
  /(?:^|_)(?:alias|atlas|bonus|bus|campus|canvas|focus|status|virus)$/;
const ES_PLURAL_WORD_RE =
  /(?:^|_)(?:alias|atlas|bonus|bus|campus|canvas|focus|status|virus)es$/;

function singularize(name: string): string {
  const lower = name.toLowerCase();
  if (INVARIANT_S_SINGULAR_RE.test(lower)) {
    return lower;
  }
  if (lower.endsWith("ies") && lower.length > 4) {
    return `${lower.slice(0, -3)}y`;
  }
  if (
    lower.endsWith("sses") ||
    lower.endsWith("xes") ||
    lower.endsWith("zzes") ||
    lower.endsWith("ches") ||
    lower.endsWith("shes") ||
    ES_PLURAL_WORD_RE.test(lower)
  ) {
    return lower.slice(0, -2);
  }
  if (lower.endsWith("s") && !lower.endsWith("ss") && lower.length > 2) {
    return lower.slice(0, -1);
  }
  return lower;
}

function normalizeIdentifier(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();
}

function isValueCompatibleWithColumn(value: unknown, column: Column): boolean {
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value !== "string" && typeof value !== "number") {
    return false;
  }
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    return false;
  }
  // Do not trim: leading or trailing whitespace is significant in text keys
  // (e.g. `"acme "` vs `"acme"` in PostgreSQL).
  const str = String(value);
  if (str.length === 0 || str.length > 200) {
    return false;
  }
  const format = (column.datatype.format ?? "").toLowerCase();
  const typeName = (column.datatype.name ?? "").toLowerCase();
  const group = column.datatype.group;

  if (typeName.includes("uuid") || format.includes("uuid")) {
    return UUID_RE.test(str);
  }
  if (group === "numeric") {
    return INTEGER_RE.test(str);
  }
  if (group === "string") {
    // Reject obvious URLs, JSON blobs, or whitespace-containing strings as entity IDs.
    return !/\s/.test(str) && !str.includes("://");
  }
  return false;
}

interface TableTarget {
  column: Column;
  schema: string;
  table: Table;
}

interface EntityIndex {
  byKeyName: Map<string, TableTarget[]>;
  byPrefix: Map<string, TableTarget[]>;
}

const entityIndexCache = new WeakMap<AdapterIntrospectResult, EntityIndex>();

function fkTargetKey(schema: string, table: string, column: string): string {
  return `${schema}\0${table}\0${column}`;
}

function buildEntityIndex(introspection: AdapterIntrospectResult): EntityIndex {
  const cached = entityIndexCache.get(introspection);
  if (cached) {
    return cached;
  }

  const byKeyName = new Map<string, TableTarget[]>();
  const byPrefix = new Map<string, TableTarget[]>();

  const register = (
    map: Map<string, TableTarget[]>,
    key: string,
    target: TableTarget,
  ) => {
    const list = map.get(key) ?? [];
    if (
      !list.some(
        (item) =>
          item.schema === target.schema &&
          item.table.name === target.table.name &&
          item.column.name === target.column.name,
      )
    ) {
      list.push(target);
      map.set(key, list);
    }
  };

  // Collect all FK aliases in a single O(columns) schema pass.
  const fkAliasesByTarget = new Map<string, string[]>();
  for (const otherSchema of Object.values(introspection.schemas)) {
    for (const otherTable of Object.values(otherSchema.tables)) {
      for (const col of Object.values(otherTable.columns)) {
        if (col.fkSchema && col.fkTable && col.fkColumn) {
          const refKey = fkTargetKey(col.fkSchema, col.fkTable, col.fkColumn);
          let aliases = fkAliasesByTarget.get(refKey);
          if (!aliases) {
            aliases = [];
            fkAliasesByTarget.set(refKey, aliases);
          }
          aliases.push(normalizeIdentifier(col.name));
        }
      }
    }
  }

  for (const [schemaName, schema] of Object.entries(introspection.schemas)) {
    // Skip internal Postgres / Prisma migration tables.
    if (
      schemaName === "pg_catalog" ||
      schemaName === "information_schema" ||
      schemaName.startsWith("pg_")
    ) {
      continue;
    }
    for (const table of Object.values(schema.tables)) {
      if (table.name.startsWith("_prisma_")) {
        continue;
      }
      const pkCols = Object.values(table.columns).filter(
        (c) => c.pkPosition !== null,
      );
      if (pkCols.length !== 1) {
        continue;
      }
      const pk = pkCols[0]!;
      const target: TableTarget = { column: pk, schema: schemaName, table };
      const tableNorm = normalizeIdentifier(table.name);
      const singular = singularize(tableNorm);
      const pkNorm = normalizeIdentifier(pk.name);

      // e.g. `order_id`, `orders_id` -> orders.id
      register(byKeyName, `${singular}_${pkNorm}`, target);
      register(byKeyName, `${tableNorm}_${pkNorm}`, target);
      if (pkNorm === "id") {
        register(byKeyName, `${singular}_id`, target);
        register(byKeyName, `${tableNorm}_id`, target);
        register(byPrefix, singular, target);
        register(byPrefix, tableNorm, target);
      }
      // Also match explicit FK column names pointing to this PK.
      const fkAliases = fkAliasesByTarget.get(
        fkTargetKey(schemaName, table.name, pk.name),
      );
      if (fkAliases) {
        for (const alias of fkAliases) {
          register(byKeyName, alias, target);
        }
      }
    }
  }

  const index: EntityIndex = { byKeyName, byPrefix };
  entityIndexCache.set(introspection, index);
  return index;
}

/**
 * Deterministically correlates scalar workflow payload fields and workflowId
 * prefixes against introspected database primary keys and foreign-key names.
 * Only emits a match when the table target is unambiguous and the scalar value
 * passes strict column datatype validation (UUID, integer, or compact string).
 */
export function matchPayloadEntities(args: {
  introspection: AdapterIntrospectResult | undefined;
  values: Array<{ source: string; value: unknown }>;
  workflowId: string;
}): CorrelatedDatabaseEntity[] {
  const { introspection, values, workflowId } = args;
  if (!introspection) {
    return [];
  }

  const { byKeyName, byPrefix } = buildEntityIndex(introspection);
  if (byKeyName.size === 0 && byPrefix.size === 0) {
    return [];
  }

  const results: CorrelatedDatabaseEntity[] = [];
  const seen = new Set<string>();

  const pushEntity = (entity: CorrelatedDatabaseEntity) => {
    const dedupKey = `${entity.source}\n${entity.jsonPath ?? ""}\n${entity.schema}.${entity.table}.${entity.column}=${entity.value}`;
    if (seen.has(dedupKey)) {
      return;
    }
    seen.add(dedupKey);
    results.push(entity);
  };

  const lookupPrefixTargets = (rawPrefix: string): TableTarget[] => {
    const normalized = normalizeIdentifier(rawPrefix);
    const direct = byPrefix.get(normalized);
    if (direct && direct.length > 0) {
      return direct;
    }
    return byPrefix.get(singularize(normalized)) ?? [];
  };

  const tryEmitWorkflowIdMatch = (
    rawPrefix: string,
    candidateId: string,
  ): boolean => {
    const targets = lookupPrefixTargets(rawPrefix);
    if (targets.length === 0) {
      return false;
    }
    if (targets.length === 1) {
      const target = targets[0]!;
      if (isValueCompatibleWithColumn(candidateId, target.column)) {
        pushEntity({
          column: target.column.name,
          operator: "=",
          schema: target.schema,
          source: "workflowId",
          table: target.table.name,
          value: candidateId,
        });
      }
    }
    // Prefix matched a registered table (uniquely or ambiguously); stop searching.
    return true;
  };

  // 1. Match workflowId conventions like `order-42`, `order:42`, `orders/42`, `order_42`, `purchase_order_42`, `order_uuid`
  const explicitMatch = /^([a-z][a-z0-9_]{1,40})[-:/](.+)$/i.exec(workflowId);
  const resolvedExplicit =
    explicitMatch !== null &&
    tryEmitWorkflowIdMatch(explicitMatch[1]!, explicitMatch[2]!);

  if (!resolvedExplicit && workflowId.includes("_")) {
    // Check underscore boundaries right-to-left so multi-word prefixes like
    // `purchase_order` stay intact instead of splitting on an earlier `_`.
    for (
      let idx = workflowId.lastIndexOf("_");
      idx > 0;
      idx = workflowId.lastIndexOf("_", idx - 1)
    ) {
      const rawPrefix = workflowId.slice(0, idx);
      if (!/^[a-z][a-z0-9_]{1,40}$/i.test(rawPrefix)) {
        continue;
      }
      const candidateId = workflowId.slice(idx + 1);
      if (candidateId.length === 0) {
        continue;
      }
      if (tryEmitWorkflowIdMatch(rawPrefix, candidateId)) {
        break;
      }
    }
  }

  // 2. Walk payload / memo objects up to depth 4.
  const walk = (
    node: unknown,
    source: string,
    path: string,
    depth: number,
  ): void => {
    if (
      depth > 4 ||
      node === null ||
      node === undefined ||
      typeof node !== "object"
    ) {
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < Math.min(node.length, 20); i++) {
        walk(node[i], source, joinPayloadPath(path, i), depth + 1);
      }
      return;
    }
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      const nextPath = joinPayloadPath(path, key);
      if (typeof val === "string" || typeof val === "number") {
        const keyNorm = normalizeIdentifier(key);
        const targets = byKeyName.get(keyNorm) ?? [];
        if (targets.length === 1) {
          const target = targets[0]!;
          if (isValueCompatibleWithColumn(val, target.column)) {
            pushEntity({
              column: target.column.name,
              jsonPath: nextPath,
              operator: "=",
              schema: target.schema,
              source,
              table: target.table.name,
              value: String(val),
            });
          }
        }
      } else if (val !== null && typeof val === "object") {
        walk(val, source, nextPath, depth + 1);
      }
    }
  };

  for (const entry of values) {
    walk(entry.value, entry.source, "", 0);
  }

  return results;
}
