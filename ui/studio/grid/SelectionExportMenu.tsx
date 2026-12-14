import type { RowSelectionState } from "@tanstack/react-table";
import { ChevronDown, Copy } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { type ColumnDatatypesById } from "../../lib/format-bytes";
import { cn } from "../../lib/utils";
import type { GridSelectionRange } from "./cell-selection";
import {
  buildCellSelectionExportTable,
  buildRowSelectionExportTable,
  buildSelectionExportFilename,
  downloadSelectionExport,
  type SelectionExportFormat,
  type SelectionExportTable,
  serializeSelectionExport,
} from "./selection-export";

interface SelectionExportMenuProps {
  cellSelectionRange: GridSelectionRange | null;
  columnIds: string[];
  columns?: ColumnDatatypesById;
  filenameBase: string;
  rows: Record<string, unknown>[];
  rowSelectionState: RowSelectionState;
}

/**
 * Renders the `copy as` menu for the current grid selection. Any view that
 * renders the shared `DataGrid` can mount it, so cell ranges and row
 * selections export the same way everywhere.
 */
export function SelectionExportMenu(props: SelectionExportMenuProps) {
  const {
    cellSelectionRange,
    columnIds,
    columns,
    filenameBase,
    rowSelectionState,
    rows,
  } = props;
  const [isOpen, setOpen] = useState(false);
  const [includeColumnHeader, setIncludeColumnHeader] = useState(true);
  const selectedRowCount =
    Object.values(rowSelectionState).filter(Boolean).length;

  const hasSelection = cellSelectionRange != null || selectedRowCount > 0;

  // The menu hides itself without a selection but stays mounted. Close it
  // then, so it does not reopen by itself when a selection comes back.
  useEffect(() => {
    if (!hasSelection) {
      setOpen(false);
    }
  }, [hasSelection]);

  if (!hasSelection) {
    return null;
  }

  function buildSelectionExportTable(): SelectionExportTable | null {
    if (cellSelectionRange) {
      return buildCellSelectionExportTable({
        columnIds,
        columns,
        range: cellSelectionRange,
        rows,
      });
    }

    if (selectedRowCount > 0) {
      return buildRowSelectionExportTable({
        columnIds,
        columns,
        rowSelectionState,
        rows,
      });
    }

    return null;
  }

  // `null` means there is nothing to export. An empty string is a real
  // export, for example one NULL cell as csv without the header.
  function buildSerializedSelectionExport(
    format: SelectionExportFormat,
  ): string | null {
    const table = buildSelectionExportTable();

    // No rows (for example a range kept from an earlier, longer result) or no
    // columns: there is nothing to export, so leave the clipboard alone.
    if (!table || table.rows.length === 0 || table.columnIds.length === 0) {
      return null;
    }

    return serializeSelectionExport({
      table,
      format,
      includeColumnHeader,
    });
  }

  function handleCopySelectionExport(format: SelectionExportFormat) {
    const content = buildSerializedSelectionExport(format);

    setOpen(false);

    if (
      content == null ||
      typeof navigator.clipboard?.writeText !== "function"
    ) {
      return;
    }

    void navigator.clipboard.writeText(content).catch((error) => {
      console.error("Failed to copy selection export:", error);
    });
  }

  function handleSaveSelectionExport(format: SelectionExportFormat) {
    const content = buildSerializedSelectionExport(format);

    setOpen(false);

    if (content == null) {
      return;
    }

    downloadSelectionExport({
      content,
      filename: buildSelectionExportFilename({
        base: filenameBase,
        format,
      }),
      format,
    });
  }

  return (
    <DropdownMenu
      open={isOpen}
      onOpenChange={(open) => {
        setOpen(open);

        if (open) {
          setIncludeColumnHeader(true);
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          aria-expanded={isOpen}
          aria-label="Copy selection as"
          variant="ghost"
          className={cn(
            "h-8 shrink-0 gap-1.5 px-2.5 font-sans text-muted-foreground hover:text-foreground",
            isOpen && "bg-secondary text-foreground",
          )}
        >
          <Copy data-icon="inline-start" />
          <span>Copy as</span>
          <ChevronDown className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="bottom"
        className="w-[220px] max-w-[calc(100vw-2rem)] overflow-hidden p-1 font-sans"
      >
        <DropdownMenuCheckboxItem
          checked={includeColumnHeader}
          className="rounded-lg font-sans text-sm font-medium"
          onCheckedChange={(checked) =>
            setIncludeColumnHeader(checked === true)
          }
          onSelect={(event) => {
            event.preventDefault();
          }}
        >
          include column header
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <div className="p-0.5">
          {[
            {
              action: () => handleCopySelectionExport("markdown"),
              label: "copy markdown",
            },
            {
              action: () => handleCopySelectionExport("csv"),
              label: "copy csv",
            },
            {
              action: () => handleCopySelectionExport("json"),
              label: "copy json",
            },
            {
              action: () => handleSaveSelectionExport("markdown"),
              label: "save markdown",
            },
            {
              action: () => handleSaveSelectionExport("csv"),
              label: "save csv",
            },
            {
              action: () => handleSaveSelectionExport("json"),
              label: "save json",
            },
          ].map((item) => (
            <DropdownMenuItem
              key={item.label}
              className="rounded-lg font-sans text-sm font-medium"
              onSelect={item.action}
            >
              {item.label}
            </DropdownMenuItem>
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
