import dayjs from "dayjs";
import { TriangleAlert } from "lucide-react";
import { useMemo } from "react";

import { canShowSchemaChange } from "../../../../data/migration-contracts";
import type { StudioMigration } from "../../../../data/migrations";
import { Skeleton } from "../../../components/ui/skeleton";
import { useMigrations } from "../../../hooks/use-migrations";
import { useNavigation } from "../../../hooks/use-navigation";
import { useUiState } from "../../../hooks/use-ui-state";
import { cn } from "../../../lib/utils";
import {
  diffContracts,
  summarizeDiff,
} from "../../../schema-diff/contract-diff";
import { SchemaDiff } from "../../../schema-diff/SchemaDiff";
import { StudioHeader } from "../../StudioHeader";
import type { ViewProps } from "../View";

function shortHash(hash: string | null): string {
  if (!hash) {
    return "∅";
  }

  return hash.replace(/^sha256:/, "").slice(0, 7);
}

function MigrationListItem(props: {
  index: number;
  isSelected: boolean;
  migration: StudioMigration;
  onSelect: () => void;
}) {
  const { index, isSelected, migration, onSelect } = props;
  const { fromHash, contractBefore, contractAfter } = migration;
  const stats = useMemo(
    () =>
      canShowSchemaChange({ fromHash, contractBefore, contractAfter })
        ? summarizeDiff(diffContracts(contractBefore, contractAfter).stats)
        : [],
    [fromHash, contractBefore, contractAfter],
  );

  return (
    <button
      className={cn(
        "group flex w-full flex-col gap-1 rounded-md px-3 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        "hover:bg-secondary",
        isSelected && "bg-accent ring-1 ring-inset ring-border",
      )}
      data-testid={`migration-list-item-${migration.id}`}
      onClick={onSelect}
      type="button"
    >
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "min-w-7 font-mono text-2xs tabular-nums",
            isSelected ? "text-foreground" : "text-muted-foreground",
          )}
        >
          #{index}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium capitalize text-foreground">
          {migration.displayName}
        </span>
        {migration.isDestructive && (
          <TriangleAlert
            aria-label="Destructive migration"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        )}
      </div>
      <div className="flex items-center gap-2 pl-9">
        <span className="text-xs text-muted-foreground">
          {migration.appliedAt
            ? dayjs(migration.appliedAt).format("MMM D, HH:mm:ss")
            : "unknown time"}
        </span>
        <span className="text-xs text-muted-foreground/70">
          {migration.operations.length} op
          {migration.operations.length === 1 ? "" : "s"}
        </span>
      </div>
      {stats.length > 0 && (
        <div className="flex flex-wrap gap-1 pl-9">
          {stats.slice(0, 3).map((chip) => (
            <span
              key={chip}
              className={cn(
                // Light pill in the exact brand colour; ink text keeps it readable.
                "rounded-full px-1.5 py-px font-mono text-2xs text-foreground/80",
                chip.startsWith("+") && "bg-prism-cyan/15",
                chip.startsWith("−") && "bg-prism-red/12",
                chip.startsWith("~") && "bg-prism-yellow/25",
              )}
            >
              {chip}
            </span>
          ))}
        </div>
      )}
    </button>
  );
}

const CONTRACT_UNAVAILABLE_MESSAGE =
  "This migration's contract is not available, so its schema change cannot be shown.";

export function MigrationsView(_props: ViewProps) {
  const { hasMigrationLedger, isLoading, isError, migrations } =
    useMigrations();
  const { migrationParam, setMigrationParam } = useNavigation();
  const [showAllModels, setShowAllModels] = useUiState<boolean>(
    "migrations:show-all-models",
    false,
  );
  const [detailsPanelHeight, setDetailsPanelHeight] = useUiState<number>(
    "migrations:details-panel-height",
    256,
  );
  const selectedMigration = useMemo(() => {
    if (migrationParam) {
      const match = migrations.find(
        (migration) => String(migration.id) === migrationParam,
      );

      if (match) {
        return match;
      }
    }

    return migrations[0] ?? null;
  }, [migrationParam, migrations]);

  const showSchemaChange =
    selectedMigration !== null && canShowSchemaChange(selectedMigration);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <StudioHeader title="Migrations">
        {migrations.length > 0 && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {migrations.length}
          </span>
        )}
      </StudioHeader>

      {!hasMigrationLedger ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
          No migration ledger was found in this database.
        </div>
      ) : isLoading ? (
        <div className="flex flex-1 gap-4 p-4">
          <div className="flex w-72 flex-col gap-2">
            {Array.from({ length: 8 }).map((_, index) => (
              <Skeleton key={index} className="h-14 w-full" />
            ))}
          </div>
          <Skeleton className="h-full flex-1" />
        </div>
      ) : isError ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
          Failed to load the migration ledger. Check the database connection and
          retry.
        </div>
      ) : migrations.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
          The migration ledger is empty. Apply a migration with Prisma to see it
          here.
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <aside
            className="flex w-72 shrink-0 flex-col gap-px overflow-y-auto border-r border-border p-2"
            data-testid="migration-list"
          >
            {migrations.map((migration, position) => (
              <MigrationListItem
                key={migration.id}
                index={migrations.length - position}
                isSelected={selectedMigration?.id === migration.id}
                migration={migration}
                onSelect={() => {
                  void setMigrationParam(String(migration.id));
                }}
              />
            ))}
          </aside>

          <main className="relative flex min-w-0 flex-1 flex-col">
            {selectedMigration && (
              <SchemaDiff
                scoped={false}
                before={
                  showSchemaChange ? selectedMigration.contractBefore : null
                }
                after={
                  showSchemaChange ? selectedMigration.contractAfter : null
                }
                title={selectedMigration.displayName}
                fromLabel={shortHash(selectedMigration.fromHash)}
                toLabel={shortHash(selectedMigration.toHash)}
                appliedAt={selectedMigration.appliedAt}
                operations={selectedMigration.operations}
                showAllModels={showAllModels}
                onShowAllModelsChange={setShowAllModels}
                detailsPanelHeight={detailsPanelHeight}
                onDetailsPanelHeightChange={setDetailsPanelHeight}
                missingSnapshotsMessage={CONTRACT_UNAVAILABLE_MESSAGE}
              />
            )}
          </main>
        </div>
      )}
    </div>
  );
}
