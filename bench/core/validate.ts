import Ajv2020, { type ErrorObject } from "ajv/dist/2020";

import type { BenchMetric, BenchResults } from "./format";
import resultsSchema from "./results.schema.json";

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateSchema = ajv.compile<BenchResults>(resultsSchema);

export type ValidationResult =
  | { valid: true; results: BenchResults }
  | { valid: false; errors: string[] };

/**
 * Checks a parsed results file against `results.schema.json`, then checks the
 * rules JSON Schema cannot express: `startedAt` is a real time, dataset names
 * and metric ids are unique, ids start with the suite, every metric's
 * `dataset` is listed in `datasets`, timing metrics are in ms or percent,
 * percents lie from 0 to 100, `min`, `max`,
 * `median` and `p95` agree with the samples, and `p95` is not below the
 * median. The number of samples is not checked against `config.measuredRuns`:
 * a suite may record fewer, for example when a run fails.
 */
export function validateResults(value: unknown): ValidationResult {
  if (!validateSchema(value)) {
    return {
      valid: false,
      errors: (validateSchema.errors ?? []).map(formatSchemaError),
    };
  }

  const errors: string[] = [];
  const startedAt = Date.parse(value.startedAt);

  if (
    Number.isNaN(startedAt) ||
    new Date(startedAt).toISOString().slice(0, 19) !==
      value.startedAt.slice(0, 19)
  ) {
    errors.push(`startedAt ${value.startedAt} is not a real UTC time`);
  }

  const datasetNames = new Set<string>();

  for (const dataset of value.datasets) {
    if (datasetNames.has(dataset.name)) {
      errors.push(`dataset "${dataset.name}" is listed more than once`);
    }

    datasetNames.add(dataset.name);
  }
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

    errors.push(...checkMetricValues(metric));
  }

  return errors.length > 0
    ? { valid: false, errors }
    : { valid: true, results: value };
}

function checkMetricValues(metric: BenchMetric): string[] {
  const errors: string[] = [];
  let smallest = Number.POSITIVE_INFINITY;
  let largest = Number.NEGATIVE_INFINITY;

  // A loop, not Math.min(...samples): spreading a large array overflows the stack.
  for (const sample of metric.samples) {
    smallest = Math.min(smallest, sample);
    largest = Math.max(largest, sample);
  }
  const prefix = `metric ${metric.id}:`;

  if (
    metric.kind === "timing" &&
    metric.unit !== "ms" &&
    metric.unit !== "percent"
  ) {
    errors.push(
      `${prefix} a timing metric must be in ms or percent, not ${metric.unit}`,
    );
  }

  if (metric.unit === "percent" && largest > 100) {
    errors.push(`${prefix} a percent must be from 0 to 100, not ${largest}`);
  }

  if (metric.min !== smallest) {
    errors.push(
      `${prefix} min ${metric.min} is not the smallest sample (${smallest})`,
    );
  }

  if (metric.max !== largest) {
    errors.push(
      `${prefix} max ${metric.max} is not the largest sample (${largest})`,
    );
  }

  if (metric.p95 < metric.median) {
    errors.push(
      `${prefix} p95 ${metric.p95} is below the median ${metric.median}`,
    );
  }

  for (const name of ["median", "p95"] as const) {
    if (metric[name] < smallest || metric[name] > largest) {
      errors.push(
        `${prefix} ${name} ${metric[name]} is outside the samples (${smallest} to ${largest})`,
      );
    }
  }

  return errors;
}

function formatSchemaError(error: ErrorObject): string {
  const property =
    typeof error.params.additionalProperty === "string"
      ? `: ${error.params.additionalProperty}`
      : "";

  return `${error.instancePath || "/"} ${error.message ?? "invalid"}${property}`;
}
