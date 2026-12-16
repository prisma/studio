/**
 * The tables the browser scenarios open, in the datasets `bench/datasets`
 * seeds. `bench:ui` seeds the same datasets as `bench:data`, so both
 * benchmarks measure the same data.
 */
import type { DatasetInfo } from "../core/format";
import type { BenchDatabase as OpenedDatabase } from "../core/postgres";
import { seedDatasets, type SeededDataset, toDatasetInfo } from "../datasets";
import type { BenchDatabase } from "../targets/types";
import type { UiDatasets } from "./scenario";

export const UI_DATASETS: UiDatasets = {
  big: {
    database: "main",
    dataset: "rows5m",
    markerColumn: "email",
    schema: "public",
    table: "rows_5m",
  },
  largeValues: {
    database: "main",
    dataset: "largevalues",
    markerColumn: "body",
    schema: "public",
    table: "large_values",
  },
  manyTables: {
    database: "manyTables",
    dataset: "tables1500",
    schema: "public",
  },
  wide: {
    database: "main",
    dataset: "wide71",
    markerColumn: "c01_text",
    schema: "public",
    table: "wide_71",
  },
};

export interface SeededUiDatasets {
  /** Connection strings by logical database. They include credentials. */
  connectionStrings: Record<BenchDatabase, string>;
  info: DatasetInfo[];
}

export async function seedUiDatasets(
  database: OpenedDatabase,
  options: { log: (line: string) => void; scale: number },
): Promise<SeededUiDatasets> {
  const seeded = await seedDatasets(database, options);

  return {
    connectionStrings: connectionStringsOf(seeded),
    info: toDatasetInfo(seeded, options.scale),
  };
}

/** The connection string of each logical database the scenarios use. */
export function connectionStringsOf(
  seeded: readonly SeededDataset[],
): Record<BenchDatabase, string> {
  const find = (database: BenchDatabase) => {
    const dataset = seeded.find((candidate) => candidate.database === database);

    if (!dataset) {
      throw new Error(`No dataset was seeded in the ${database} database.`);
    }

    return dataset.connectionString;
  };

  return { main: find("main"), manyTables: find("manyTables") };
}
