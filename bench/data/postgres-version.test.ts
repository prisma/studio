import { describe, expect, it } from "vitest";

import { assertSupportedPostgres } from "./measure";

describe("assertSupportedPostgres", () => {
  it.each(["17.12", "17.0", "18.1", "18beta1"])(
    "accepts PostgreSQL %s",
    (version) => {
      expect(() => assertSupportedPostgres(version)).not.toThrow();
    },
  );

  it.each(["16.4", "13.18"])(
    "refuses PostgreSQL %s, which has no EXPLAIN (SERIALIZE)",
    (version) => {
      expect(() => assertSupportedPostgres(version)).toThrow(
        `The query benchmark needs PostgreSQL 17 or later, for EXPLAIN (SERIALIZE); this server runs ${version}.`,
      );
    },
  );
});
