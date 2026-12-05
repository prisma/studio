import { useState } from "react";
import { createRoot } from "react-dom/client";

import { createStudioBFFClient } from "../../data/bff";
import { createSQLiteAdapter } from "../../data/sqlite-core";
import { Studio } from "../../ui";

type StudioThemeMode = NonNullable<Parameters<typeof Studio>[0]["themeMode"]>;

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error('Element "#root" not found');
}

const adapter = createSQLiteAdapter({
  executor: createStudioBFFClient({ url: "/api/query" }),
});

function SQLiteDemoApp() {
  // Owning the theme mode here makes Studio show its appearance controls, so
  // light and dark mode can be checked from the demo.
  const [themeMode, setThemeMode] = useState<StudioThemeMode>("system");

  return (
    <main style={{ display: "flex", height: "100vh", padding: "12px" }}>
      <Studio
        adapter={adapter}
        onThemeModeChange={setThemeMode}
        themeMode={themeMode}
      />
    </main>
  );
}

createRoot(rootElement).render(<SQLiteDemoApp />);
