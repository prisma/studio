import { useMutation } from "@tanstack/react-query";

import { useStudio } from "../studio/context";
import { selfHealOnWriteError } from "./refresh-introspection";
import {
  useActiveTableQueryCollection,
  type UseActiveTableQueryProps,
} from "./use-active-table-query";
import { addRowIdToResult } from "./utils/add-row-id-to-result";

export function useActiveTableInsert(query: UseActiveTableQueryProps) {
  const { adapter, onEvent, queryClient } = useStudio();
  const { activeTable, refetch } = useActiveTableQueryCollection(query);
  const { schema = null, name: table = null } = activeTable ?? {};

  return useMutation({
    mutationKey: ["schema", schema, "table", table, "insert"],
    async mutationFn(rows: Record<string, unknown>[]) {
      if (!activeTable) {
        throw new Error("Active table is not available");
      }

      const [error, result] = await adapter.insert(
        { rows, table: activeTable },
        {},
      );

      if (error) {
        onEvent({
          name: "studio_operation_error",
          payload: {
            operation: "insert",
            query: error.query,
            error,
          },
        });

        // Schema drift can surface as a Postgres type-mismatch on insert.
        // Invalidate cached introspection so the editor can re-render with
        // the correct column type, then still throw so the user-facing error
        // is preserved.
        selfHealOnWriteError({ error, queryClient });

        // The rows are stored; only reading them back failed. Resolve, so the
        // table view clears the new-row drafts (saving them again would insert
        // them twice) and the rows are read again from the database.
        if (error.committed) {
          return addRowIdToResult(
            { rows: [], query: error.query ?? { parameters: [], sql: "" } },
            activeTable,
          );
        }

        throw error;
      }

      onEvent({
        name: "studio_operation_success",
        payload: {
          operation: "insert",
          query: result.query,
          error: undefined,
        },
      });

      return addRowIdToResult(result, activeTable);
    },
    async onSuccess() {
      await refetch();
    },
    retry: false,
  });
}
