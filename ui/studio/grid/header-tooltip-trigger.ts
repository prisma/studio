/**
 * Marks the grid header's tooltip triggers (the key, required, computed and
 * auto-increment icons, and the column name and type).
 *
 * Escape on one of them only closes its tooltip: the grid's page-wide Escape
 * handler skips keys from inside these, so the cell selection stays. The key
 * isn't stopped, so a column drag started on one still cancels on Escape.
 */
export const HEADER_TOOLTIP_TRIGGER_ATTRIBUTE = "data-header-tooltip-trigger";

/** Whether `target` is, or is inside, a grid header tooltip trigger. */
export function isHeaderTooltipTrigger(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(`[${HEADER_TOOLTIP_TRIGGER_ATTRIBUTE}]`) != null
  );
}
