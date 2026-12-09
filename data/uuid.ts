import type { Column } from "./adapter";

/**
 * A UUID written the way Studio displays it: 8-4-4-4-12 hex digits, in any
 * letter case.
 *
 * Version and variant bits are deliberately not checked. Databases store and
 * compare every such value as a uuid, including the nil and max UUIDs,
 * UUIDv6-v8 and IDs from tools that do not set those bits, so Studio must let
 * people filter and search by all of them.
 *
 * Braced (`{...}`) and unhyphenated forms are not accepted: Studio never
 * displays them, and only Postgres would understand them.
 */
const UUID_LITERAL_PATTERN =
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export function isUuidLiteral(value: string): boolean {
  return UUID_LITERAL_PATTERN.test(value);
}

/** A scalar column whose declared type is `uuid`. */
export function isUuidColumn(column: Column): boolean {
  return (
    !column.datatype.isArray && column.datatype.name.toLowerCase() === "uuid"
  );
}
