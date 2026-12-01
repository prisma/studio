import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useRef,
  useState,
} from "react";

import {
  PopoverCell,
  PopoverCellContent,
  PopoverCellTrigger,
} from "../../components/ui/popover-cell";
import { isGridInteractionSuppressionActive } from "../../lib/grid-interaction-suppression";
import { cn } from "../../lib/utils";
import { Cell, CellProps } from "./Cell";

export interface WriteableCellProps {
  cellComponent: ReactNode;
  inputComponent: ReactNode;
  linkComponent: ReactNode;
  containerProps?: Omit<CellProps, "children" | "ref">;
  isEditorOpen?: boolean;
  onRequestClose?: () => void;
  onRequestOpen?: () => void;
}

export function WriteableCell(props: WriteableCellProps) {
  const {
    cellComponent,
    containerProps,
    inputComponent,
    isEditorOpen,
    linkComponent,
    onRequestClose,
    onRequestOpen,
  } = props;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  // Whether the cell already had focus when this click started. The grid
  // focuses cells on mousedown, so by the time `click` fires every clicked
  // cell looks focused; this remembers the state from before the press.
  const wasFocusedAtPointerDownRef = useRef(false);
  const isControlled = isEditorOpen !== undefined;
  const open = isControlled ? isEditorOpen : uncontrolledOpen;

  function openEditor() {
    if (!isControlled) {
      setUncontrolledOpen(true);
    }

    onRequestOpen?.();
  }

  function closeEditor() {
    if (!isControlled) {
      setUncontrolledOpen(false);
    }

    onRequestClose?.();
  }

  const content = (
    <div className="flex w-full min-w-0 items-center justify-between gap-2">
      <div className="min-w-0 flex-1 truncate">{cellComponent}</div>
      {linkComponent}
    </div>
  );

  if (!open) {
    return (
      // Like a spreadsheet: the first click focuses and selects (the grid
      // handles that on mousedown). Clicking the focused cell again,
      // double-click, Enter or F2 edits.
      <Cell
        {...containerProps}
        onClick={(event) => {
          const wasFocused = wasFocusedAtPointerDownRef.current;
          wasFocusedAtPointerDownRef.current = false;

          if (
            !wasFocused ||
            event.shiftKey ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey
          ) {
            containerProps?.onClick?.(event);
            return;
          }

          composeOpenHandler(containerProps?.onClick, openEditor)(event);
        }}
        onDoubleClick={(event) => {
          // Modified double-clicks belong to selection, like modified clicks.
          if (
            event.shiftKey ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey
          ) {
            containerProps?.onDoubleClick?.(event);
            return;
          }

          composeOpenHandler(containerProps?.onDoubleClick, openEditor)(event);
        }}
        onMouseDown={(event) => {
          wasFocusedAtPointerDownRef.current =
            containerProps?.["data-focused"] === true;
          containerProps?.onMouseDown?.(event);
        }}
        withContextMenu={false}
      >
        {content}
      </Cell>
    );
  }

  return (
    <PopoverCell
      open={open}
      onOpenChange={(nextOpen) => !nextOpen && closeEditor()}
    >
      <PopoverCellTrigger asChild>
        <Cell {...containerProps} withContextMenu={false}>
          {content}
        </Cell>
      </PopoverCellTrigger>
      <PopoverCellContent
        align="start"
        alignOffset={-1}
        className={cn(
          // Square top-left: the editor grows out of the cell it covers, so no
          // sliver of the cell's focus outline shows past a rounded corner.
          "p-0 z-30 gap-0 rounded-tl-none",
          "w-[calc(var(--radix-popover-trigger-width)+1px)] max-w-72 min-w-max",
        )}
        sideOffset={-40}
      >
        <div>{inputComponent}</div>
      </PopoverCellContent>
    </PopoverCell>
  );
}

function composeOpenHandler(
  forwardedHandler: ((event: ReactMouseEvent<unknown>) => void) | undefined,
  openEditor: () => void,
) {
  return (event: ReactMouseEvent<unknown>) => {
    forwardedHandler?.(event);

    if (event.defaultPrevented) {
      return;
    }

    if (shouldSuppressCellOpen(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    openEditor();
  };
}

function shouldSuppressCellOpen(event: ReactMouseEvent<unknown>) {
  if (event.button !== 0) {
    return true;
  }

  return isGridInteractionSuppressionActive();
}
