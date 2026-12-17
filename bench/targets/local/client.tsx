/**
 * Browser entry of the local benchmark host: a minimal embedder of Studio,
 * like Prisma CLI or Console, with nothing else on the page.
 *
 * The imports name Studio's source files so this file type-checks without a
 * build, but `build.ts` bundles them from the published `dist/` output. The
 * benchmark therefore measures the code users install, not a fresh build of
 * the source.
 */
import "../../../ui/index.css";

import { createRoot } from "react-dom/client";

import { createStudioBFFClient } from "../../../data/bff/index";
import { createPostgresAdapter } from "../../../data/postgres-core/index";
import { Studio } from "../../../ui/index";

const TOKEN_META_NAME = "studio-bench-token";
const TOKEN_HEADER = "x-studio-bench-token";

const token =
  document
    .querySelector(`meta[name="${TOKEN_META_NAME}"]`)
    ?.getAttribute("content") ?? "";
const database =
  new URLSearchParams(window.location.search).get("db") ?? "main";
const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error('Element "#root" not found');
}

const executor = createStudioBFFClient({
  customHeaders: { [TOKEN_HEADER]: token },
  url: `/api/query?db=${encodeURIComponent(database)}`,
});

createRoot(rootElement).render(
  <Studio
    adapter={createPostgresAdapter({ executor })}
    databaseLabel={`benchmark ${database}`}
    hasDatabase
  />,
);
