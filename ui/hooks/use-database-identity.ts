import { useEffect } from "react";

import type { SqlEditorDialect } from "../../data/adapter";
import { cleanLabelForDisplay } from "../../data/database-label";
import { useStudio } from "../studio/context";
import { useIntrospection } from "./use-introspection";

export interface DatabaseIdentity {
  /** What Studio shows: the host's label, else the introspected name. */
  label: string;
  /** The name the database itself reports, when known. */
  databaseName?: string;
  /** Human name of the database engine, e.g. `PostgreSQL`. */
  engine?: string;
}

const ENGINE_NAMES: Record<SqlEditorDialect, string> = {
  mysql: "MySQL",
  postgresql: "PostgreSQL",
  sqlite: "SQLite",
};

/**
 * Which database this Studio is connected to.
 *
 * The embedder's `databaseLabel` wins because it can name things the database
 * cannot, such as the host or the Console project and branch. Without one,
 * the name the database reports during introspection is used.
 */
export function useDatabaseIdentity(): DatabaseIdentity | null {
  const { adapter, databaseLabel } = useStudio();
  const { data, hasResolvedIntrospection } = useIntrospection();

  // Placeholder data after a failed first load must not name a database.
  // Shown as is, but without invisible or direction-override characters.
  const databaseName = hasResolvedIntrospection
    ? cleanLabelForDisplay(data.databaseName ?? "").trim() || undefined
    : undefined;
  const label = databaseLabel ?? databaseName;

  if (!label) {
    return null;
  }

  const dialect = adapter?.capabilities?.sqlDialect;

  return {
    label,
    ...(databaseName ? { databaseName } : {}),
    ...(dialect ? { engine: ENGINE_NAMES[dialect] } : {}),
  };
}

/**
 * A `host[:port]/database` label: a host (`localhost`, a dotted name, an IPv6
 * literal, or anything with a port) and one path segment.
 */
const HOST_AND_DATABASE_PATTERN =
  /^((?:localhost|\[[0-9a-f:.]+\]|[^\s/]*[.:][^\s/]*))\/([^\s/]+)$/i;

/**
 * A database label with the part that differs first, for places that cut
 * text from the end (the sidebar, browser tabs): a `host:port/database`
 * label becomes `database · host:port`. The port stays, because local
 * databases often share a name (every Prisma Postgres dev database is
 * `template1`) and differ only by port. Any other label is the host's own
 * wording or a bare name, and is kept as it is.
 */
export function formatDatabaseLabelForDisplay(label: string): string {
  const hostAndDatabase = HOST_AND_DATABASE_PATTERN.exec(label);

  return hostAndDatabase
    ? `${hostAndDatabase[2]} · ${hostAndDatabase[1]}`
    : label;
}

/** The browser tab title for a database label, e.g. `template1 · localhost:51214 · Prisma Studio`. */
export function formatDocumentTitle(label: string): string {
  return `${formatDatabaseLabelForDisplay(label)} · Prisma Studio`;
}

/**
 * Studios on this page that currently own the tab title, oldest first, and
 * the host's title from before the first of them took over. The newest owner
 * shows its title; when owners leave, the next one (or the host) gets it back.
 */
const titleOwners: Array<{ title: string }> = [];
let hostTitle: string | null = null;

function applyOwnedTitle() {
  const owner = titleOwners.at(-1);

  if (owner) {
    document.title = owner.title;
    return;
  }

  if (hostTitle !== null) {
    document.title = hostTitle;
    hostTitle = null;
  }
}

/**
 * Puts the database label in the browser tab title, so tabs connected to
 * different databases can be told apart. Only active when the embedder opts
 * in with `documentTitle`, since hosts like Console own their tab title.
 * The host's title comes back when the last such Studio unmounts.
 */
export function useDatabaseDocumentTitle() {
  const { documentTitle } = useStudio();
  const label = useDatabaseIdentity()?.label;

  useEffect(() => {
    if (!documentTitle || !label) {
      return;
    }

    if (titleOwners.length === 0) {
      hostTitle = document.title;
    }

    const owner = { title: formatDocumentTitle(label) };
    titleOwners.push(owner);
    applyOwnedTitle();

    return () => {
      const index = titleOwners.indexOf(owner);

      if (index !== -1) {
        titleOwners.splice(index, 1);
      }

      applyOwnedTitle();
    };
  }, [documentTitle, label]);
}
