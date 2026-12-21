/**
 * Marks the grid's tooltip triggers: in the header, the key, required,
 * computed and auto-increment icons and the column name and type; in the
 * footer, a cut-off row count.
 *
 * Escape that closes one of their open tooltips only closes the tooltip: the
 * grid's page-wide Escape handler skips that press (see
 * `watchHeaderTooltipEscapes`), so the cell selection stays, and the next
 * Escape clears it as usual. The key isn't stopped, so a column drag started
 * on a trigger still cancels on Escape.
 */
export const HEADER_TOOLTIP_TRIGGER_ATTRIBUTE = "data-header-tooltip-trigger";

const OPEN_HEADER_TOOLTIP_TRIGGER = `[${HEADER_TOOLTIP_TRIGGER_ATTRIBUTE}][data-state$="open"]`;
const escapesClosingHeaderTooltips = new WeakSet<Event>();

/**
 * Notes Escape presses that close an open header tooltip, including one
 * opened by hovering, where focus (and the key's target) is still the grid.
 *
 * Radix closes the tooltip from a capture listener on the document, and
 * React re-renders before the grid's own Escape handler runs, so by then the
 * tooltip already looks closed. A capture listener on the window runs first
 * and sees it open. Returns a function that stops watching.
 */
export function watchHeaderTooltipEscapes(): () => void {
  const listener = (event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      document.querySelector(OPEN_HEADER_TOOLTIP_TRIGGER) != null
    ) {
      escapesClosingHeaderTooltips.add(event);
    }
  };

  window.addEventListener("keydown", listener, true);

  return () => {
    window.removeEventListener("keydown", listener, true);
  };
}

/** Whether this Escape press closed an open header tooltip. */
export function isEscapeClosingHeaderTooltip(event: Event): boolean {
  return escapesClosingHeaderTooltips.has(event);
}
