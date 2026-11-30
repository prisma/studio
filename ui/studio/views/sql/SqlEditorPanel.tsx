import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import { useUiState } from "../../../hooks/use-ui-state";

const SQL_EDITOR_HEIGHT_UI_STATE_KEY = "sql-editor:height";
const DEFAULT_HEIGHT_PX = 200;
const MIN_HEIGHT_PX = 96;
/** Must match the panel's `max-h-[70%]`, which applies without measuring. */
const MAX_PARENT_HEIGHT_RATIO = 0.7;
const KEYBOARD_STEP_PX = 16;

function clampHeight(panel: HTMLElement, height: number): number {
  const parentHeight = panel.parentElement?.clientHeight ?? 0;
  const maxHeight =
    parentHeight > 0
      ? Math.floor(parentHeight * MAX_PARENT_HEIGHT_RATIO)
      : Number.POSITIVE_INFINITY;

  return Math.max(MIN_HEIGHT_PX, Math.min(maxHeight, Math.round(height)));
}

/**
 * Holds the SQL editor at a set height that the user can change. Keeps the
 * in-progress drag to itself so dragging does not re-render the SQL view.
 */
export function SqlEditorPanel({ children }: { children: ReactNode }) {
  const [savedHeight, setSavedHeight] = useUiState<number | null>(
    SQL_EDITOR_HEIGHT_UI_STATE_KEY,
    null,
    { persistent: true },
  );
  const [draftHeight, setDraftHeight] = useState<number | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    height: number | null;
    pointerId: number;
    startHeight: number;
    startY: number;
  } | null>(null);

  useEffect(() => {
    if (!isResizing) {
      return;
    }

    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";

    const handlePointerMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      const panel = panelRef.current;

      if (!drag || !panel || event.pointerId !== drag.pointerId) {
        return;
      }

      drag.height = clampHeight(
        panel,
        drag.startHeight + (event.clientY - drag.startY),
      );
      setDraftHeight(drag.height);
    };

    // A cancelled pointer reports no usable position, so both endings keep the
    // last height the user saw.
    const handlePointerEnd = (event: PointerEvent) => {
      const drag = dragRef.current;

      if (!drag || event.pointerId !== drag.pointerId) {
        return;
      }

      dragRef.current = null;
      setIsResizing(false);
      setDraftHeight(null);

      if (drag.height !== null) {
        setSavedHeight(drag.height);
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerEnd);
    window.addEventListener("pointercancel", handlePointerEnd);

    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerEnd);
      window.removeEventListener("pointercancel", handlePointerEnd);
    };
  }, [isResizing, setSavedHeight]);

  function handlePointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !panelRef.current || dragRef.current) {
      return;
    }

    dragRef.current = {
      height: null,
      pointerId: event.pointerId,
      startHeight: panelRef.current.getBoundingClientRect().height,
      startY: event.clientY,
    };
    setIsResizing(true);
    event.preventDefault();
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const panel = panelRef.current;

    if (!panel) {
      return;
    }

    const currentHeight = panel.getBoundingClientRect().height;
    const requestedHeight = {
      ArrowDown: currentHeight + KEYBOARD_STEP_PX,
      ArrowUp: currentHeight - KEYBOARD_STEP_PX,
      End: Number.MAX_SAFE_INTEGER,
      Home: MIN_HEIGHT_PX,
    }[event.key];

    if (requestedHeight === undefined) {
      return;
    }

    event.preventDefault();
    setSavedHeight(clampHeight(panel, requestedHeight));
  }

  return (
    <div
      className="relative max-h-[70%] min-h-24 shrink border-b border-border bg-background"
      data-testid="sql-editor-panel"
      ref={panelRef}
      style={{ height: `${draftHeight ?? savedHeight ?? DEFAULT_HEIGHT_PX}px` }}
    >
      <div className="h-full overflow-hidden">{children}</div>
      <button
        aria-label="Resize SQL editor"
        className="group absolute inset-x-0 -bottom-1.5 z-10 flex h-3 cursor-row-resize touch-none items-center justify-center outline-none"
        data-testid="sql-editor-resize-handle"
        onDoubleClick={() => setSavedHeight(null)}
        onKeyDown={handleKeyDown}
        onPointerDown={handlePointerDown}
        title="Drag to resize. Double-click to reset."
        type="button"
      >
        <span className="h-1 w-10 rounded-full bg-border transition-colors group-hover:bg-muted-foreground/60 group-focus-visible:bg-muted-foreground" />
      </button>
    </div>
  );
}
