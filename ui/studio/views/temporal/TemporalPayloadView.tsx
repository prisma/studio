import { ArrowUpRight, ChevronRight } from "lucide-react";
import { Fragment, useEffect, useState } from "react";

import { joinPayloadPath } from "@/data/temporal";
import { cn } from "@/ui/lib/utils";

/** Nested objects and arrays this deep start open; deeper ones start folded. */
const OPEN_DEPTH = 2;

type Container = Record<string, unknown> | unknown[];

export interface PayloadEntityLink {
  href: string;
  label: string;
}

export interface PayloadRevealRequest {
  /** Monotonic signal bumped on explicit match navigation so collapsed ancestors reopen. */
  nonce: number;
  /** Canonical ancestor paths to reopen for the navigated match. */
  paths: ReadonlySet<string>;
}

function isContainer(value: unknown): value is Container {
  return typeof value === "object" && value !== null;
}

function entriesOf(
  value: Container,
): Array<{ displayName: string; segment: string | number; value: unknown }> {
  return Array.isArray(value)
    ? value.map((item, index) => ({
        displayName: String(index),
        segment: index,
        value: item,
      }))
    : Object.entries(value).map(([key, item]) => ({
        displayName: key,
        segment: key,
        value: item,
      }));
}

/** "3 fields" or "2 items": what a folded object or array holds. */
export function payloadSizeText(value: Container): string {
  const count = entriesOf(value).length;

  return Array.isArray(value)
    ? `${count} ${count === 1 ? "item" : "items"}`
    : `${count} ${count === 1 ? "field" : "fields"}`;
}

/**
 * Finds case-insensitive ranges of `needle` mapped back to UTF-16 offsets in
 * the original `text`, handling characters whose lowercase form changes length
 * (such as `İ` -> `i\u0307`) as well as surrogate pairs.
 */
function findCaseInsensitiveRanges(
  text: string,
  needle: string,
): Array<[number, number]> {
  const needleLower = needle.toLowerCase();
  if (!needleLower) {
    return [];
  }

  let folded = "";
  const startMap: number[] = [];
  const endMap: number[] = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const lowerPart = text.slice(i, i + step).toLowerCase();
    for (let k = 0; k < lowerPart.length; k++) {
      startMap.push(i);
      endMap.push(i + step);
    }
    folded += lowerPart;
    i += step;
  }

  const ranges: Array<[number, number]> = [];
  let foldedCursor = 0;
  let origCursor = 0;
  while (foldedCursor <= folded.length - needleLower.length) {
    const matchIdx = folded.indexOf(needleLower, foldedCursor);
    if (matchIdx === -1) {
      break;
    }
    const matchEndIdx = matchIdx + needleLower.length - 1;
    const origStart = startMap[matchIdx]!;
    const origEnd = endMap[matchEndIdx]!;
    if (origStart >= origCursor) {
      ranges.push([origStart, origEnd]);
      origCursor = origEnd;
    }
    let nextFolded = matchIdx + needleLower.length;
    while (nextFolded < startMap.length && startMap[nextFolded]! < origEnd) {
      nextFolded++;
    }
    foldedCursor = nextFolded;
  }

  return ranges;
}

/** Highlights case-insensitive occurrences of `query` inside `text`. */
function highlightMatches(
  text: string,
  query: string | undefined,
): React.ReactNode {
  const needle = query?.trim();
  if (!needle) {
    return withBreakPoints(text);
  }
  const ranges = findCaseInsensitiveRanges(text, needle);
  if (ranges.length === 0) {
    return withBreakPoints(text);
  }
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let key = 0;

  for (const [start, end] of ranges) {
    if (start > cursor) {
      parts.push(
        <Fragment key={key++}>
          {withBreakPoints(text.slice(cursor, start))}
        </Fragment>,
      );
    }
    parts.push(
      <mark
        key={key++}
        className="rounded-xs bg-amber-500/25 px-0.5 text-foreground"
      >
        {text.slice(start, end)}
      </mark>,
    );
    cursor = end;
  }

  if (cursor < text.length) {
    parts.push(
      <Fragment key={key++}>{withBreakPoints(text.slice(cursor))}</Fragment>,
    );
  }

  return parts;
}

/** Lets a long ID such as `inv_demo_2992660` wrap after `_`, `-`, `.`, `/`, `:` or `@` rather than mid-word. */
function withBreakPoints(text: string): React.ReactNode {
  if (text.length <= 12) {
    return text;
  }

  return text.split(/(?<=[_\-./:@])/).map((part, index) => (
    <Fragment key={index}>
      {index > 0 ? <wbr /> : null}
      {part}
    </Fragment>
  ));
}

function ScalarValue(props: {
  entityLink?: PayloadEntityLink;
  highlightQuery?: string;
  value: unknown;
}) {
  const { entityLink, highlightQuery, value } = props;

  const chip = entityLink ? (
    <a
      className="ml-1.5 inline-flex items-center gap-0.5 rounded-sm border border-border bg-muted/60 px-1 py-0 text-2xs font-mono text-muted-foreground hover:border-foreground/30 hover:text-foreground"
      data-testid="temporal-entity-chip"
      href={entityLink.href}
      title={`Open ${entityLink.label} in Table view`}
    >
      <span>{entityLink.label}</span>
      <ArrowUpRight aria-hidden className="size-2.5" />
    </a>
  ) : null;

  if (value === null) {
    return <span className="text-muted-foreground italic">null</span>;
  }

  if (typeof value === "string") {
    return value === "" ? (
      <span className="text-muted-foreground italic">empty</span>
    ) : (
      <span className="break-words whitespace-pre-wrap text-foreground">
        {highlightMatches(value, highlightQuery)}
        {chip}
      </span>
    );
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return (
      <span className="text-sky-700 tabular-nums dark:text-sky-300">
        {highlightMatches(String(value), highlightQuery)}
        {chip}
      </span>
    );
  }

  return (
    <span className="text-foreground">
      {highlightMatches(String(value), highlightQuery)}
      {chip}
    </span>
  );
}

function Fields(props: {
  depth: number;
  entityLinksByPath?: ReadonlyMap<string, PayloadEntityLink>;
  forceOpenPaths?: ReadonlySet<string>;
  highlightQuery?: string;
  path: string;
  revealRequest?: PayloadRevealRequest;
  value: Container;
}) {
  const entries = entriesOf(props.value);
  const isArrayParent = Array.isArray(props.value);

  if (entries.length === 0) {
    return (
      <p className="text-muted-foreground italic">
        {isArrayParent ? "No items" : "No fields"}
      </p>
    );
  }

  return (
    <dl className="grid grid-cols-[minmax(6ch,max-content)_minmax(min(18ch,50%),1fr)] items-baseline gap-x-3 gap-y-1">
      {entries.map(({ displayName, segment, value }) => {
        const fieldPath = joinPayloadPath(props.path, segment);
        return (
          <Field
            key={fieldPath}
            depth={props.depth}
            entityLinksByPath={props.entityLinksByPath}
            fieldPath={fieldPath}
            forceOpenPaths={props.forceOpenPaths}
            highlightQuery={props.highlightQuery}
            name={displayName}
            revealRequest={props.revealRequest}
            value={value}
          />
        );
      })}
    </dl>
  );
}

function Field(props: {
  depth: number;
  entityLinksByPath?: ReadonlyMap<string, PayloadEntityLink>;
  fieldPath: string;
  forceOpenPaths?: ReadonlySet<string>;
  highlightQuery?: string;
  name: string;
  revealRequest?: PayloadRevealRequest;
  value: unknown;
}) {
  const {
    depth,
    entityLinksByPath,
    fieldPath,
    forceOpenPaths,
    highlightQuery,
    name,
    revealRequest,
    value,
  } = props;
  const shouldForceOpen = forceOpenPaths?.has(fieldPath) ?? false;
  const searchKey = highlightQuery ?? forceOpenPaths;
  const shouldReveal = revealRequest?.paths.has(fieldPath) ?? false;
  const revealNonce = revealRequest?.nonce;
  const [isOpen, setIsOpen] = useState(
    depth < OPEN_DEPTH || shouldForceOpen || shouldReveal,
  );

  useEffect(() => {
    if (shouldForceOpen) {
      setIsOpen(true);
    }
  }, [searchKey, shouldForceOpen]);

  useEffect(() => {
    if (revealNonce !== undefined && shouldReveal) {
      setIsOpen(true);
    }
  }, [revealNonce, shouldReveal]);

  if (!isContainer(value) || entriesOf(value).length === 0) {
    return (
      <div className="contents">
        <dt className="truncate text-2xs text-muted-foreground" title={name}>
          {highlightMatches(name, highlightQuery)}
        </dt>
        <dd className="min-w-0">
          {isContainer(value) ? (
            <span className="text-muted-foreground italic">
              {Array.isArray(value) ? "No items" : "No fields"}
            </span>
          ) : (
            <ScalarValue
              entityLink={entityLinksByPath?.get(fieldPath)}
              highlightQuery={highlightQuery}
              value={value}
            />
          )}
        </dd>
      </div>
    );
  }

  return (
    <div className="col-span-2 flex min-w-0 flex-col gap-1">
      <dt>
        <button
          type="button"
          aria-expanded={isOpen}
          className="-ml-1 flex max-w-full items-center gap-1 rounded-sm px-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setIsOpen((open) => !open)}
        >
          <ChevronRight
            aria-hidden
            className={cn(
              "size-3 shrink-0 transition-transform",
              isOpen && "rotate-90",
            )}
          />
          <span className="truncate">
            {highlightMatches(name, highlightQuery)}
          </span>
          <span className="shrink-0 font-sans text-2xs text-muted-foreground/80">
            {payloadSizeText(value)}
          </span>
        </button>
      </dt>
      {isOpen ? (
        <dd className="ml-1.5 border-l border-border pl-3">
          <Fields
            depth={depth + 1}
            entityLinksByPath={entityLinksByPath}
            forceOpenPaths={forceOpenPaths}
            highlightQuery={highlightQuery}
            path={fieldPath}
            revealRequest={revealRequest}
            value={value}
          />
        </dd>
      ) : null}
    </div>
  );
}

/**
 * A payload as a list of fields: names on the left, values on the right, with
 * nested objects and arrays indented and folded past two levels. Strings show
 * without quotes; numbers and booleans have their own colour.
 */
export function TemporalPayloadView(props: {
  className?: string;
  entityLinksByPath?: ReadonlyMap<string, PayloadEntityLink>;
  forceOpenPaths?: ReadonlySet<string>;
  highlightQuery?: string;
  revealRequest?: PayloadRevealRequest;
  value: unknown;
}) {
  const {
    className,
    entityLinksByPath,
    forceOpenPaths,
    highlightQuery,
    revealRequest,
    value,
  } = props;

  return (
    <div
      className={cn(
        "overflow-auto rounded-md border border-border bg-background px-3 py-2.5 font-mono text-xs leading-5",
        className,
      )}
      data-testid="temporal-payload-view"
    >
      {isContainer(value) ? (
        <Fields
          depth={0}
          entityLinksByPath={entityLinksByPath}
          forceOpenPaths={forceOpenPaths}
          highlightQuery={highlightQuery}
          path=""
          revealRequest={revealRequest}
          value={value}
        />
      ) : (
        <ScalarValue highlightQuery={highlightQuery} value={value} />
      )}
    </div>
  );
}
