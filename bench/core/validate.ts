import Ajv2020 from "ajv/dist/2020";

import type { BenchResults } from "./format";
import resultsSchema from "./results.schema.json";

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateSchema = ajv.compile<BenchResults>(resultsSchema);

export type ValidationResult =
  | { valid: true; results: BenchResults }
  | { valid: false; errors: string[] };

/**
 * Checks a parsed results file against `results.schema.json`, then checks the
 * rules JSON Schema cannot express: metric ids are unique and start with the
 * suite, and every metric's `dataset` is listed in `datasets`.
 */
export function validateResults(value: unknown): ValidationResult {
  if (!validateSchema(value)) {
    return {
      valid: false,
      errors: (validateSchema.errors ?? []).map(
        (error) => `${error.instancePath || "/"} ${error.message ?? "invalid"}`,
      ),
    };
  }

  const errors: string[] = [];
  const datasetNames = new Set(value.datasets.map((dataset) => dataset.name));
  const seenIds = new Set<string>();

  for (const metric of value.metrics) {
    if (seenIds.has(metric.id)) {
      errors.push(`metric id ${metric.id} appears more than once`);
    }

    seenIds.add(metric.id);

    if (!metric.id.startsWith(`${value.suite}.`)) {
      errors.push(
        `metric id ${metric.id} must start with the suite "${value.suite}."`,
      );
    }

    if (metric.dataset !== undefined && !datasetNames.has(metric.dataset)) {
      errors.push(
        `metric ${metric.id} refers to dataset "${metric.dataset}", which is not listed in datasets`,
      );
    }
  }

  return errors.length > 0
    ? { valid: false, errors }
    : { valid: true, results: value };
}
