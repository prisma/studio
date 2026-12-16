import type { Diagnostic, LintSource } from "@codemirror/lint";

import type {
  AdapterSqlLintDetails,
  AdapterSqlLintDiagnostic,
  AdapterSqlLintOptions,
  AdapterSqlLintResult,
} from "../../../../data/adapter";
import type { Either } from "../../../../data/type-utils";

type SqlLintRunner = (
  details: AdapterSqlLintDetails,
  options: AdapterSqlLintOptions,
) => Promise<Either<Error, AdapterSqlLintResult>>;

interface LintState {
  abortController: AbortController | null;
  requestId: number;
}

export function createSqlLintSource(args: {
  lintSql: SqlLintRunner;
  schema?: string;
  schemaVersion?: string;
}): {
  dispose: () => void;
  source: LintSource;
} {
  const { lintSql, schema, schemaVersion } = args;
  const state: LintState = {
    abortController: null,
    requestId: 0,
  };

  const source: LintSource = async (view) => {
    const sql = view.state.doc.toString();

    if (sql.trim().length === 0) {
      state.abortController?.abort();
      state.abortController = null;
      return [];
    }

    state.abortController?.abort();
    const abortController = new AbortController();
    state.abortController = abortController;
    const requestId = state.requestId + 1;
    state.requestId = requestId;

    const [error, result] = await lintSql(
      {
        schema,
        schemaVersion,
        sql,
      },
      { abortSignal: abortController.signal },
    );

    if (abortController.signal.aborted || state.requestId !== requestId) {
      return [];
    }

    if (error) {
      return [
        {
          from: 0,
          message: error.message,
          severity: "warning",
          source: "studio",
          to: Math.min(1, sql.length),
        } satisfies Diagnostic,
      ];
    }

    return result.diagnostics.map((diagnostic) =>
      clampDiagnostic(diagnostic, sql.length),
    );
  };

  return {
    dispose() {
      state.abortController?.abort();
      state.abortController = null;
    },
    source,
  };
}

function clampDiagnostic(
  diagnostic: AdapterSqlLintDiagnostic,
  sqlLength: number,
): Diagnostic {
  const from = clamp(toPosition(diagnostic.from), 0, sqlLength);
  const to = toPosition(diagnostic.to);

  // A zero-width diagnostic is a point, such as "syntax error at end of
  // input". CodeMirror draws it as a marker between two characters.
  if (to === toPosition(diagnostic.from)) {
    return {
      ...diagnostic,
      from,
      to: from,
    };
  }

  // Keep a range at least one character wide so it stays visible.
  const rangeFrom = Math.min(from, Math.max(sqlLength - 1, 0));

  return {
    ...diagnostic,
    from: rangeFrom,
    to: Math.min(sqlLength, Math.max(to, rangeFrom + 1)),
  };
}

/** A diagnostic offset as a whole number; anything else counts as 0. */
function toPosition(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.trunc(value)
    : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
