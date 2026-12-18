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

// Studio reports each launch to Prisma unless the embedder sets
// CHECKPOINT_DISABLE=1 (see README). A benchmark launches it hundreds of
// times a run, and the request would fall inside the measured window, so it
// opts out. Studio reads the setting through std-env, which in a browser
// without a `process` global reads `globalThis.__env__`.
(globalThis as { __env__?: Record<string, string> }).__env__ = {
  CHECKPOINT_DISABLE: "1",
};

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
