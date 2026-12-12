import { ArrowUpRight, ChevronRight } from "lucide-react";
import { Fragment, useEffect, useState } from "react";

import { cn } from "@/ui/lib/utils";

/** Nested objects and arrays this deep start open; deeper ones start folded. */
const OPEN_DEPTH = 2;

type Container = Record<string, unknown> | unknown[];

export interface PayloadEntityLink {
  href: string;
  label: string;
}

function isContainer(value: unknown): value is Container {
  return typeof value === "object" && value !== null;
}

function entriesOf(value: Container): Array<[string, unknown]> {
  return Array.isArray(value)
    ? value.map((item, index) => [String(index), item])
    : Object.entries(value);
}

/** "3 fields" or "2 items": what a folded object or array holds. */
export function payloadSizeText(value: Container): string {
  const count = entriesOf(value).length;

  return Array.isArray(value)
    ? `${count} ${count === 1 ? "item" : "items"}`
    : `${count} ${count === 1 ? "field" : "fields"}`;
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
  const lower = text.toLowerCase();
  const needleLower = needle.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let matchIdx = lower.indexOf(needleLower, cursor);
  let key = 0;

  while (matchIdx !== -1) {
    if (matchIdx > cursor) {
      parts.push(
        <Fragment key={key++}>
          {withBreakPoints(text.slice(cursor, matchIdx))}
        </Fragment>,
      );
    }
    parts.push(
      <mark
        key={key++}
        className="rounded-xs bg-amber-500/25 px-0.5 text-foreground"
      >
        {text.slice(matchIdx, matchIdx + needle.length)}
      </mark>,
    );
    cursor = matchIdx + needle.length;
    matchIdx = lower.indexOf(needleLower, cursor);
  }

  if (cursor < text.length) {
    parts.push(
      <Fragment key={key++}>{withBreakPoints(text.slice(cursor))}</Fragment>,
    );
  }

  return parts.length > 0 ? parts : withBreakPoints(text);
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

function joinFieldPath(
  parentPath: string,
  name: string,
  isArrayParent: boolean,
): string {
  if (isArrayParent) {
    return `${parentPath}[${name}]`;
  }
  return parentPath ? `${parentPath}.${name}` : name;
}

function Fields(props: {
  depth: number;
  entityLinksByPath?: ReadonlyMap<string, PayloadEntityLink>;
  forceOpenPaths?: ReadonlySet<string>;
  highlightQuery?: string;
  path: string;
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
      {entries.map(([name, value]) => {
        const fieldPath = joinFieldPath(props.path, name, isArrayParent);
        return (
          <Field
            key={name}
            depth={props.depth}
            entityLinksByPath={props.entityLinksByPath}
            fieldPath={fieldPath}
            forceOpenPaths={props.forceOpenPaths}
            highlightQuery={props.highlightQuery}
            name={name}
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
  value: unknown;
}) {
  const {
    depth,
    entityLinksByPath,
    fieldPath,
    forceOpenPaths,
    highlightQuery,
    name,
    value,
  } = props;
  const shouldForceOpen = forceOpenPaths?.has(fieldPath) ?? false;
  const [isOpen, setIsOpen] = useState(depth < OPEN_DEPTH || shouldForceOpen);

  useEffect(() => {
    if (shouldForceOpen) {
      setIsOpen(true);
    }
  }, [shouldForceOpen]);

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
  value: unknown;
}) {
  const {
    className,
    entityLinksByPath,
    forceOpenPaths,
    highlightQuery,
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
          value={value}
        />
      ) : (
        <ScalarValue highlightQuery={highlightQuery} value={value} />
      )}
    </div>
  );
}
