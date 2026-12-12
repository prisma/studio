import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import type { Adapter } from "../../data/adapter";
import { createStudioBFFClient } from "../../data/bff";
import { createPostgresAdapter } from "../../data/postgres-core";
import { type DemoConfig, isDemoStrictModeRequested } from "./config";
import { DemoApp } from "./DemoShell";
import { createNoDatabaseAdapter } from "./no-database-adapter";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error('Element "#root" not found');
}

const root = createRoot(rootElement);

void bootstrap().catch((error: unknown) => {
  root.render(
    <FailureState
      message={error instanceof Error ? error.message : String(error)}
    />,
  );
});

async function bootstrap(): Promise<void> {
  root.render(<LoadingState />);

  const configResponse = await fetch("/api/config");

  if (!configResponse.ok) {
    throw new Error(
      `Failed loading demo config (${configResponse.status} ${configResponse.statusText})`,
    );
  }

  const config = (await configResponse.json()) as DemoConfig;
  let adapter: Adapter;

  if (config.database.enabled) {
    const bffClient = createStudioBFFClient({
      queryInsights: config.queries.enabled === true,
      url: "/api/query",
    });

    adapter = createPostgresAdapter({
      executor: bffClient,
      queryInsights: bffClient.queryInsights,
    });
  } else {
    adapter = createNoDatabaseAdapter();
  }

  const app = (
    <DemoApp
      adapter={adapter}
      bootId={config.bootId}
      databaseLabel={config.database.label}
      documentTitle={config.database.documentTitle !== false}
      hasDatabase={config.database.enabled}
      seededAt={config.seededAt}
      aiEnabled={config.ai?.enabled === true}
      streamsUrl={config.streams?.url}
      temporalUrl={config.temporal?.url}
    />
  );

  const strictMode = isDemoStrictModeRequested(window.location.search);

  // Lets QA and e2e tests confirm which render mode the page is using.
  document.documentElement.dataset.studioDemoStrictMode = String(strictMode);

  root.render(strictMode ? <StrictMode>{app}</StrictMode> : app);
}
function LoadingState() {
  return (
    <div
      style={{
        alignItems: "center",
        color: "#0f172a",
        display: "flex",
        fontFamily:
          "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
        height: "100vh",
        justifyContent: "center",
      }}
    >
      Starting demo...
    </div>
  );
}

function FailureState(props: { message: string }) {
  return (
    <pre
      style={{
        background: "#111827",
        borderRadius: "10px",
        color: "#f9fafb",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
        margin: "24px",
        padding: "16px",
        whiteSpace: "pre-wrap",
      }}
    >
      {props.message}
    </pre>
  );
}
