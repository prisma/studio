import { describe, expect, it } from "vitest";

import { getDatasetPlans, type SeededDataset } from "../datasets";
import { connectionStringsOf, UI_DATASETS } from "./datasets";

const seeded = (
  database: SeededDataset["database"],
  connectionString: string,
): SeededDataset =>
  ({ connectionString, database }) as unknown as SeededDataset;

describe("UI_DATASETS", () => {
  it("names tables that bench/datasets seeds", () => {
    const plans = getDatasetPlans(1);
    const tables = [UI_DATASETS.big, UI_DATASETS.wide, UI_DATASETS.largeValues];

    for (const table of tables) {
      expect(plans.find((plan) => plan.name === table.dataset)).toMatchObject({
        database: table.database,
        schema: table.schema,
        table: table.table,
      });
    }

    expect(
      plans.find((plan) => plan.name === UI_DATASETS.manyTables.dataset),
    ).toMatchObject({ database: "manyTables", schema: "public" });
  });
});

describe("connectionStringsOf", () => {
  it("maps each logical database to its connection string", () => {
    expect(
      connectionStringsOf([
        seeded("main", "postgres://main"),
        seeded("main", "postgres://main"),
        seeded("manyTables", "postgres://many"),
      ]),
    ).toEqual({ main: "postgres://main", manyTables: "postgres://many" });
  });

  it("refuses datasets without the 1,500-table database", () => {
    expect(() =>
      connectionStringsOf([seeded("main", "postgres://main")]),
    ).toThrow("No dataset was seeded in the manyTables database.");
  });
});
