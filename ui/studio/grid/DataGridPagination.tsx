import { Table } from "@tanstack/react-table";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from "lucide-react";
import type {
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from "react";
import { useEffect, useId, useState } from "react";

import type { BigIntString, NumericString } from "@/data/type-utils";
import { Button } from "@/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/ui/components/ui/dropdown-menu";
import { Input } from "@/ui/components/ui/input";
import { Label } from "@/ui/components/ui/label";
import { Switch } from "@/ui/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/ui/components/ui/tooltip";
import { cn } from "@/ui/lib/utils";

import { HEADER_TOOLTIP_TRIGGER_ATTRIBUTE } from "./header-tooltip-trigger";

export interface DataGridPaginationProps {
  className?: string;
  controlsDisabled?: boolean;
  infiniteScrollEnabled?: boolean;
  onBlockedInteraction?: () => void;
  onInfiniteScrollEnabledChange?: (enabled: boolean) => void;
  table: Table<Record<string, unknown>>;
  totalRowCount?: number | bigint | NumericString | BigIntString;
  variant?: "basic" | "numeric";
}

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100, 500] as const;

export function DataGridPagination(props: DataGridPaginationProps) {
  const {
    controlsDisabled = false,
    infiniteScrollEnabled = false,
    onBlockedInteraction,
    onInfiniteScrollEnabledChange,
    table,
    totalRowCount,
    variant = "basic",
  } = props;

  const { pageIndex, pageSize } = table.getState().pagination;
  const pageCount = table.getPageCount();
  const rowCountLabel = getRowCountLabel(totalRowCount);
  const [pageDraft, setPageDraft] = useState(String(pageIndex + 1));
  const [isPageSizeMenuOpen, setIsPageSizeMenuOpen] = useState(false);
  const infiniteScrollControlId = useId();
  const pageDigitCount = Math.max(
    String(Math.max(pageCount, 1)).length,
    pageDraft.trim().length || 1,
  );
  const shouldBlockInteraction = controlsDisabled;
  const shouldDisablePageControls =
    infiniteScrollEnabled && !shouldBlockInteraction;

  useEffect(() => {
    setPageDraft(String(pageIndex + 1));
  }, [pageIndex]);

  function handleBlockedInteraction() {
    onBlockedInteraction?.();
  }

  function handleBlockedMouseDown(event: ReactMouseEvent<HTMLElement>) {
    if (!shouldBlockInteraction) {
      return;
    }

    event.preventDefault();
    handleBlockedInteraction();
  }

  function handleBlockedInputFocus(
    event: ReactFocusEvent<HTMLInputElement>,
  ): void {
    if (!shouldBlockInteraction) {
      return;
    }

    handleBlockedInteraction();
    event.currentTarget.blur();
  }

  function handleDraftKeyDown(
    event: ReactKeyboardEvent<HTMLInputElement>,
    commitDraft: (draftValue: string) => void,
  ): void {
    if (event.key !== "Enter") {
      return;
    }

    event.preventDefault();
    commitDraft(event.currentTarget.value);
  }

  function commitPageDraft(draftValue = pageDraft): void {
    if (shouldBlockInteraction || shouldDisablePageControls) {
      return;
    }

    const nextPage = parsePositiveInteger(draftValue);

    if (nextPage == null) {
      setPageDraft(String(pageIndex + 1));
      return;
    }

    const pageCountLimit = Math.max(pageCount, 1);
    const clampedPage = Math.min(Math.max(nextPage, 1), pageCountLimit);

    table.setPageIndex(clampedPage - 1);
    setPageDraft(String(clampedPage));
  }

  return (
    <div className="rounded-b-lg overflow-visible sticky bottom-0 left-0 border-t-0 w-full z-20 p-0">
      <div className="flex items-end justify-between gap-2 py-2 px-3 border-t border-table-border rounded-b-[calc(var(--radius-lg)-1px)] backdrop-blur-sm bg-background/90">
        {variant === "basic" ? (
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              aria-disabled={
                shouldBlockInteraction ||
                !table.getCanPreviousPage() ||
                undefined
              }
              className={controlsDisabled ? "opacity-70" : undefined}
              onMouseDown={handleBlockedMouseDown}
              onClick={() => {
                if (shouldBlockInteraction) {
                  handleBlockedInteraction();
                  return;
                }

                if (shouldDisablePageControls) {
                  return;
                }

                if (!table.getCanPreviousPage()) {
                  return;
                }

                table.previousPage();
              }}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              aria-disabled={
                shouldBlockInteraction || !table.getCanNextPage() || undefined
              }
              className={controlsDisabled ? "opacity-70" : undefined}
              onMouseDown={handleBlockedMouseDown}
              onClick={() => {
                if (shouldBlockInteraction) {
                  handleBlockedInteraction();
                  return;
                }

                if (shouldDisablePageControls) {
                  return;
                }

                if (!table.getCanNextPage()) {
                  return;
                }

                table.nextPage();
              }}
            >
              Next
            </Button>
          </div>
        ) : (
          // The footer sits at the bottom of the grid, so when this row wraps
          // on a narrow screen, `flex-wrap-reverse` keeps the switch on the
          // bottom line and moves the page controls above it. Dropping them
          // then shrinks the footer from the top and the switch stays in
          // place. The switch line is h-8, as tall as the page controls, so a
          // one-line footer is the same height with or without them. The
          // footer aligns to the bottom (`items-end`) and the row count is
          // h-8 too, so the row count shares the switch's line. The switch
          // and its label never shrink or wrap; when the line runs out of
          // room, the row count gives way and ends in an ellipsis, with the
          // full count in its tooltip. `flex-1` (basis 0) makes this row take
          // the free space first and shrink only to its own minimum width, so
          // the row count is cut only when the controls cannot shrink further.
          <div className="flex flex-1 flex-wrap-reverse items-center gap-2">
            <div
              className={cn(
                "flex h-8 shrink-0 items-center gap-2 px-1 font-sans text-xs",
                shouldBlockInteraction && "opacity-70",
              )}
            >
              <Switch
                id={infiniteScrollControlId}
                aria-label="Infinite scroll"
                checked={infiniteScrollEnabled}
                onMouseDown={handleBlockedMouseDown}
                onCheckedChange={(checked) => {
                  if (shouldBlockInteraction) {
                    handleBlockedInteraction();
                    return;
                  }

                  onInfiniteScrollEnabledChange?.(checked === true);
                }}
              />
              <Label
                className="cursor-pointer whitespace-nowrap font-sans text-xs font-normal text-muted-foreground"
                htmlFor={infiniteScrollControlId}
                onMouseDown={handleBlockedMouseDown}
              >
                Infinite scroll
              </Label>
            </div>
            {/*
              Infinite scroll loads rows by scrolling, so page controls do not
              apply; the footer keeps only the switch and the row count. The
              switch comes first so it stays in place when they are dropped
              on a wide screen.
            */}
            {infiniteScrollEnabled ? null : (
              <div
                aria-label="Pagination"
                className="inline-flex items-center gap-0.5 rounded-md bg-secondary p-0.5"
                role="group"
              >
                <Button
                  aria-label="Go to first page"
                  variant="ghost"
                  size="icon"
                  disabled={!table.getCanPreviousPage()}
                  aria-disabled={
                    shouldBlockInteraction ||
                    !table.getCanPreviousPage() ||
                    undefined
                  }
                  className={cn(
                    "size-7 rounded-sm text-muted-foreground shadow-none hover:bg-background hover:text-foreground",
                    controlsDisabled ? "opacity-70" : undefined,
                  )}
                  onMouseDown={handleBlockedMouseDown}
                  onClick={() => {
                    if (shouldBlockInteraction) {
                      handleBlockedInteraction();
                      return;
                    }

                    if (!table.getCanPreviousPage()) {
                      return;
                    }

                    table.setPageIndex(0);
                  }}
                >
                  <ChevronsLeft data-icon="inline-start" />
                </Button>
                <Button
                  aria-label="Go to previous page"
                  variant="ghost"
                  size="icon"
                  disabled={!table.getCanPreviousPage()}
                  aria-disabled={
                    shouldBlockInteraction ||
                    !table.getCanPreviousPage() ||
                    undefined
                  }
                  className={cn(
                    "size-7 rounded-sm text-muted-foreground shadow-none hover:bg-background hover:text-foreground",
                    controlsDisabled ? "opacity-70" : undefined,
                  )}
                  onMouseDown={handleBlockedMouseDown}
                  onClick={() => {
                    if (shouldBlockInteraction) {
                      handleBlockedInteraction();
                      return;
                    }

                    if (!table.getCanPreviousPage()) {
                      return;
                    }

                    table.previousPage();
                  }}
                >
                  <ChevronLeft data-icon="inline-start" />
                </Button>
                <div className="flex h-7 items-center gap-1.5 rounded-sm bg-background px-2 font-sans text-xs text-foreground tabular-nums shadow-sm ring-1 ring-border">
                  <Input
                    aria-disabled={shouldBlockInteraction || undefined}
                    aria-label="Page number"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    type="text"
                    value={pageDraft}
                    className={cn(
                      "h-6 w-auto min-w-0 rounded-none border-0 bg-transparent px-1 text-right font-sans text-xs text-foreground tabular-nums shadow-none focus-visible:ring-0",
                      shouldBlockInteraction && "opacity-70",
                    )}
                    style={{ width: `${pageDigitCount + 1}ch` }}
                    readOnly={shouldBlockInteraction}
                    onMouseDown={handleBlockedMouseDown}
                    onClick={() => {
                      if (shouldBlockInteraction) {
                        handleBlockedInteraction();
                      }
                    }}
                    onBlur={(event) =>
                      commitPageDraft(event.currentTarget.value)
                    }
                    onChange={(event) => setPageDraft(event.target.value)}
                    onInput={(event) =>
                      setPageDraft((event.target as HTMLInputElement).value)
                    }
                    onFocus={handleBlockedInputFocus}
                    onKeyDown={(event) =>
                      handleDraftKeyDown(event, commitPageDraft)
                    }
                  />
                  <span className="shrink-0">of</span>
                  <span className="shrink-0">{pageCount}</span>
                </div>
                <DropdownMenu
                  open={isPageSizeMenuOpen && !shouldDisablePageControls}
                  onOpenChange={(nextOpen) => {
                    if (shouldBlockInteraction) {
                      if (nextOpen) {
                        handleBlockedInteraction();
                      }

                      setIsPageSizeMenuOpen(false);
                      return;
                    }

                    setIsPageSizeMenuOpen(nextOpen);
                  }}
                >
                  <DropdownMenuTrigger asChild>
                    <Button
                      aria-disabled={shouldBlockInteraction || undefined}
                      aria-label="Rows per page"
                      variant="ghost"
                      size="sm"
                      className={cn(
                        "h-7 rounded-sm px-2 shadow-none font-sans text-xs font-normal text-muted-foreground hover:bg-background hover:text-foreground",
                        "justify-between gap-2 whitespace-nowrap",
                        controlsDisabled ? "opacity-70" : undefined,
                      )}
                      onMouseDown={handleBlockedMouseDown}
                      onClick={(event) => {
                        if (!shouldBlockInteraction) {
                          return;
                        }

                        event.preventDefault();
                        handleBlockedInteraction();
                      }}
                    >
                      <span>{pageSize} rows per page</span>
                      <ChevronDown data-icon="inline-end" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="min-w-[11rem] font-sans"
                  >
                    <DropdownMenuRadioGroup
                      value={String(pageSize)}
                      onValueChange={(value) => {
                        const nextPageSize = parsePositiveInteger(value);

                        if (nextPageSize == null) {
                          return;
                        }

                        table.setPageSize(nextPageSize);
                      }}
                    >
                      {PAGE_SIZE_OPTIONS.map((option) => (
                        <DropdownMenuRadioItem
                          key={option}
                          value={String(option)}
                          className="font-sans text-xs"
                        >
                          {option} rows per page
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  aria-label="Go to next page"
                  variant="ghost"
                  size="icon"
                  disabled={!table.getCanNextPage()}
                  aria-disabled={
                    shouldBlockInteraction ||
                    !table.getCanNextPage() ||
                    undefined
                  }
                  className={cn(
                    "size-7 rounded-sm text-muted-foreground shadow-none hover:bg-background hover:text-foreground",
                    controlsDisabled ? "opacity-70" : undefined,
                  )}
                  onMouseDown={handleBlockedMouseDown}
                  onClick={() => {
                    if (shouldBlockInteraction) {
                      handleBlockedInteraction();
                      return;
                    }

                    if (!table.getCanNextPage()) {
                      return;
                    }

                    table.nextPage();
                  }}
                >
                  <ChevronRight data-icon="inline-start" />
                </Button>
                <Button
                  aria-label="Go to last page"
                  variant="ghost"
                  size="icon"
                  disabled={!table.getCanNextPage()}
                  aria-disabled={
                    shouldBlockInteraction ||
                    !table.getCanNextPage() ||
                    undefined
                  }
                  className={cn(
                    "size-7 rounded-sm text-muted-foreground shadow-none hover:bg-background hover:text-foreground",
                    controlsDisabled ? "opacity-70" : undefined,
                  )}
                  onMouseDown={handleBlockedMouseDown}
                  onClick={() => {
                    if (shouldBlockInteraction) {
                      handleBlockedInteraction();
                      return;
                    }

                    if (!table.getCanNextPage()) {
                      return;
                    }

                    table.setPageIndex(pageCount - 1);
                  }}
                >
                  <ChevronsRight data-icon="inline-start" />
                </Button>
              </div>
            )}
          </div>
        )}
        {rowCountLabel == null ? null : <RowCount label={rowCountLabel} />}
      </div>
    </div>
  );
}

/**
 * The footer's row count. When the footer is too narrow for it, it ends in an
 * ellipsis and becomes a Tab stop with a tooltip that shows the full count on
 * hover, keyboard focus or a tap. While the whole count fits, it is plain text
 * and adds nothing to the Tab order; so does a count with no readable text
 * left (see `useRowCountTooltip`). A count that has focus when that happens
 * keeps its Tab stop until focus leaves it.
 */
function RowCount(props: { label: string }) {
  const { label } = props;
  const [ref, hasTooltip] = useRowCountTooltip(label);
  // Controlled, so the tooltip closes when the count fits again and a tap
  // can open it (Radix opens tooltips only on hover and keyboard focus).
  const [isOpen, setIsOpen] = useState(false);
  // A count that has focus keeps its Tab stop until it loses focus, even once
  // it fits again or no digit shows: taking `tabIndex` away from the focused
  // element would send focus to the page.
  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => {
    if (!hasTooltip) {
      setIsOpen(false);
    }
  }, [hasTooltip]);

  // A focused count that fit and is cut short again gets its tooltip back, as
  // focus would give it; no focus event fires, so Radix doesn't open it. It
  // runs only when one of these changes, so Escape still keeps it closed.
  useEffect(() => {
    if (hasTooltip && isFocused && document.hasFocus()) {
      setIsOpen(true);
    }
  }, [hasTooltip, isFocused]);

  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip
        open={hasTooltip && isOpen}
        onOpenChange={(open) => setIsOpen(open && hasTooltip)}
      >
        <TooltipTrigger asChild>
          {/* Plain text, not a button: it has no action. It is focusable only
              while it has a tooltip, so keyboard users can open it
              (see Architecture/non-standard-ui.md). Its click handler only
              lets a tap open the tooltip; keyboard focus already opens it. */}
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
          <span
            ref={ref}
            className="block h-8 min-w-0 truncate rounded-sm px-2 font-sans text-xs leading-8 text-muted-foreground tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            data-testid="data-grid-row-count"
            // Escape that closes this tooltip keeps the cell selection, as it
            // does for the header's tooltips.
            {...{ [HEADER_TOOLTIP_TRIGGER_ATTRIBUTE]: "" }}
            onClick={(event) => {
              if (!hasTooltip) {
                return;
              }

              // Radix closes a tooltip when its trigger is clicked, which
              // would close the one a tap just opened. Preventing the event
              // skips that handler; a tap or click elsewhere still closes it.
              event.preventDefault();
              setIsOpen(true);
            }}
            onFocus={() => setIsFocused(true)}
            onBlur={(event) => {
              // The browser also fires blur when the whole window loses
              // focus, for example on a switch to another app, but the count
              // stays the active element then and gets focus back on return.
              if (document.activeElement !== event.currentTarget) {
                setIsFocused(false);
              }
            }}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={hasTooltip || isFocused ? 0 : undefined}
          >
            {label}
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-xs tabular-nums">
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * Tracks whether the row count gets a tooltip and a Tab stop: only while it is
 * cut short and still readable, that is, while at least its first digit and
 * the ellipsis show, and while it lies wholly inside every box that clips it.
 *
 * A narrow footer can squeeze the count to its padding, or push it past the
 * card's edge. A Tab stop there would land on nothing readable, open no
 * tooltip, and make the browser scroll the clipping box to bring it into
 * view, shifting the card. The same scroll would happen for a count only
 * partly inside a clipping box, so that one gets no Tab stop either.
 *
 * It measures again when the count, its footer or a clipping box is resized,
 * when the window is resized (which zooming does too), and when `label`
 * changes. Returns a callback ref for the count and whether it has a tooltip.
 */
function useRowCountTooltip(
  label: string,
): [(node: HTMLSpanElement | null) => void, boolean] {
  const [node, setNode] = useState<HTMLSpanElement | null>(null);
  const [hasTooltip, setHasTooltip] = useState(false);

  useEffect(() => {
    if (!node) {
      setHasTooltip(false);
      return;
    }

    const clippingBoxes: HTMLElement[] = [];

    for (
      let ancestor = node.parentElement;
      ancestor;
      ancestor = ancestor.parentElement
    ) {
      if (getComputedStyle(ancestor).overflowX !== "visible") {
        clippingBoxes.push(ancestor);
      }
    }

    const measure = () => {
      setHasTooltip(isRowCountReadablyTruncated(node, clippingBoxes));
    };

    measure();
    window.addEventListener("resize", measure);

    if (typeof ResizeObserver === "undefined") {
      return () => {
        window.removeEventListener("resize", measure);
      };
    }

    const observer = new ResizeObserver(measure);

    for (const element of [node, node.parentElement, ...clippingBoxes]) {
      if (element) {
        observer.observe(element);
      }
    }

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [node, label]);

  return [setNode, hasTooltip];
}

function isRowCountReadablyTruncated(
  node: HTMLElement,
  clippingBoxes: HTMLElement[],
): boolean {
  if (node.scrollWidth <= node.clientWidth) {
    return false;
  }

  // Everything is compared in `getBoundingClientRect` pixels, which include
  // any CSS `zoom` on an ancestor, so a host page that scales Studio gets the
  // same answer. `clientWidth` and the like are scaled to match.
  const box = node.getBoundingClientRect();
  // Half a pixel of slack for sub-pixel layout.
  const isInsideClippingBoxes = clippingBoxes.every((clippingBox) => {
    const clip = getInnerBox(clippingBox);

    return box.left >= clip.left - 0.5 && box.right <= clip.right + 0.5;
  });

  if (!isInsideClippingBoxes) {
    return false;
  }

  const style = getComputedStyle(node);
  const scale = getScale(node, box);
  const textWidth =
    (node.clientWidth -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight)) *
    scale;

  return textWidth >= getReadableWidth(node, style, scale);
}

/** How much an element is scaled, for example by CSS `zoom`. */
function getScale(element: HTMLElement, box: DOMRect): number {
  return element.offsetWidth > 0 ? box.width / element.offsetWidth : 1;
}

/** An element's box inside its borders, where it clips its content. */
function getInnerBox(element: HTMLElement): { left: number; right: number } {
  const box = element.getBoundingClientRect();
  const scale = getScale(element, box);
  const left = box.left + element.clientLeft * scale;

  return { left, right: left + element.clientWidth * scale };
}

/**
 * The width of the count's first character and an ellipsis: the least that
 * still shows part of the number. The character is measured in place, so it
 * has the count's real font and figures; the ellipsis is measured on a
 * canvas, falling back to 1em where text can't be measured there.
 */
function getReadableWidth(
  node: HTMLElement,
  style: CSSStyleDeclaration,
  scale: number,
): number {
  const fontSize = parseFloat(style.fontSize);
  let firstCharacterWidth = fontSize * scale;
  const text = node.firstChild;

  if (text instanceof Text && text.length > 0) {
    const range = document.createRange();

    range.setStart(text, 0);
    range.setEnd(text, 1);
    firstCharacterWidth = range.getBoundingClientRect().width;
  }

  return firstCharacterWidth + getEllipsisWidth(style, fontSize) * scale;
}

let measuringContext: CanvasRenderingContext2D | null | undefined;

function getEllipsisWidth(
  style: CSSStyleDeclaration,
  fontSize: number,
): number {
  if (measuringContext === undefined) {
    measuringContext = document.createElement("canvas").getContext("2d");
  }

  if (!measuringContext) {
    return fontSize;
  }

  // Built from the longhands: Chrome leaves the computed `font` shorthand
  // empty when, for example, `font-feature-settings` is set.
  measuringContext.font = [
    style.fontStyle,
    style.fontWeight,
    style.fontSize,
    style.fontFamily,
  ].join(" ");

  return measuringContext.measureText("\u2026").width;
}

function getRowCountLabel(
  totalRowCount: DataGridPaginationProps["totalRowCount"],
): string | null {
  if (totalRowCount == null) {
    return null;
  }

  // A `number` above Number.MAX_SAFE_INTEGER has already lost precision
  // before BigInt() could see it, so hide the label instead of showing a
  // rounded total; exact large counts must arrive as bigint or string. This
  // also covers `Infinity`, which adapters use when rows cannot be counted.
  if (
    typeof totalRowCount === "number" &&
    !Number.isSafeInteger(totalRowCount)
  ) {
    return null;
  }

  let rowCount: bigint;

  try {
    rowCount = BigInt(totalRowCount);
  } catch {
    return null;
  }

  if (rowCount < BigInt(0)) {
    return null;
  }

  const formattedRowCount = rowCount.toLocaleString("en-US");

  return `${formattedRowCount} ${rowCount === BigInt(1) ? "row" : "rows"}`;
}

function parsePositiveInteger(value: string): number | null {
  const trimmedValue = value.trim();

  if (!/^\d+$/.test(trimmedValue)) {
    return null;
  }

  const parsedValue = Number(trimmedValue);

  if (
    !Number.isInteger(parsedValue) ||
    !Number.isSafeInteger(parsedValue) ||
    parsedValue <= 0
  ) {
    return null;
  }

  return parsedValue;
}
