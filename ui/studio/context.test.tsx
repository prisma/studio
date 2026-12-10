import { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { process } from "std-env";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { check } from "../../checkpoint";
import { type Adapter, AdapterError } from "../../data/adapter";
import {
  StudioContextProvider,
  type StudioThemeMode,
  useStudio,
} from "./context";

const { toastErrorMock } = vi.hoisted(() => ({
  toastErrorMock: vi.fn(),
}));

// The operation-error path under test reports through sonner toasts. Mock the
// module (including the `Toaster` component rendered by the provider) so the
// toast arguments can be asserted directly.
vi.mock("sonner", () => ({
  Toaster: () => null,
  toast: {
    error: toastErrorMock,
  },
}));

vi.mock("../hooks/use-navigation", () => ({
  NavigationContextProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  createUrl: () => "#",
}));

vi.mock("../hooks/use-theme", () => ({
  useTheme: () => ({
    hasCustomTheme: false,
  }),
}));

vi.mock("../../checkpoint", () => ({
  check: vi.fn(() => Promise.resolve()),
}));

// std-env evaluates `isCI` once at import time from the environment, so telemetry
// tests can't control it through process.env. Pin it here (off by default) so the
// suite behaves the same on a developer machine and on CI.
const stdEnvState = vi.hoisted(() => ({ isCI: false }));

vi.mock("std-env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("std-env")>();
  return {
    ...actual,
    get isCI() {
      return stdEnvState.isCI;
    },
  };
});

vi.mock("./NuqsHashAdapter", () => ({
  NuqsHashAdapter: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const systemThemeListeners = new Set<
  ((event: MediaQueryListEvent) => void) | (() => void)
>();
let systemPrefersDark = false;

function createAdapter(): Adapter {
  return {
    capabilities: {},
    delete: vi.fn(),
    insert: vi.fn(),
    introspect: vi.fn(),
    query: vi.fn(),
    raw: vi.fn(),
    update: vi.fn(),
  } as unknown as Adapter;
}

type RenderHarnessProps = {
  adapter?: Adapter;
  databaseLabel?: string;
  documentTitle?: boolean;
  hasDatabase?: boolean;
  onThemeModeChange?: (themeMode: StudioThemeMode) => void;
  streamsUrl?: string;
  themeMode?: StudioThemeMode;
};

function renderHarness(props?: RenderHarnessProps) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let currentProps = {
    ...props,
    adapter: props?.adapter ?? createAdapter(),
  };

  let latestStudio: ReturnType<typeof useStudio> | undefined;

  function Harness() {
    latestStudio = useStudio();
    return null;
  }

  function render() {
    root.render(
      <StudioContextProvider
        adapter={currentProps.adapter}
        databaseLabel={currentProps.databaseLabel}
        documentTitle={currentProps.documentTitle}
        hasDatabase={currentProps.hasDatabase}
        onThemeModeChange={currentProps.onThemeModeChange}
        streamsUrl={currentProps.streamsUrl}
        themeMode={currentProps.themeMode}
      >
        <Harness />
      </StudioContextProvider>,
    );
  }

  act(() => {
    render();
  });

  return {
    cleanup() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
    getLatestStudio() {
      return latestStudio;
    },
    rerender(nextProps: RenderHarnessProps) {
      currentProps = {
        ...currentProps,
        ...nextProps,
      };

      act(() => {
        render();
      });
    },
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(assertion: () => boolean): Promise<void> {
  const timeoutMs = 2000;
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    if (assertion()) {
      return;
    }

    await flush();
  }

  throw new Error("Timed out waiting for Studio context state");
}

function emitSystemThemeChange(matches: boolean) {
  systemPrefersDark = matches;

  act(() => {
    const event = {
      matches,
      media: "(prefers-color-scheme: dark)",
    } as MediaQueryListEvent;

    for (const listener of systemThemeListeners) {
      listener(event);
    }
  });
}

beforeEach(() => {
  systemPrefersDark = false;
  systemThemeListeners.clear();
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      addEventListener: (
        _event: string,
        callback: (event: MediaQueryListEvent) => void,
      ) => {
        systemThemeListeners.add(callback);
      },
      addListener: (callback: (event: MediaQueryListEvent) => void) => {
        systemThemeListeners.add(callback);
      },
      dispatchEvent: vi.fn(),
      matches: systemPrefersDark,
      media: query,
      onchange: null,
      removeEventListener: (
        _event: string,
        callback: (event: MediaQueryListEvent) => void,
      ) => {
        systemThemeListeners.delete(callback);
      },
      removeListener: (callback: (event: MediaQueryListEvent) => void) => {
        systemThemeListeners.delete(callback);
      },
    })),
  );
  window.localStorage.clear();
  document.documentElement.className = "";
  Object.defineProperty(globalThis, "VERSION_INJECTED_AT_BUILD_TIME", {
    configurable: true,
    value: "0.25.1-test",
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  delete process.env.CHECKPOINT_DISABLE;
  stdEnvState.isCI = false;
  delete (globalThis as { VERSION_INJECTED_AT_BUILD_TIME?: string })
    .VERSION_INJECTED_AT_BUILD_TIME;
});

describe("StudioContextProvider database cache lifecycle", () => {
  it("resets cached queries only after the database configuration changes", () => {
    const resetQueriesSpy = vi
      .spyOn(QueryClient.prototype, "resetQueries")
      .mockResolvedValue();
    const initialAdapter = createAdapter();
    const harness = renderHarness({ adapter: initialAdapter });

    try {
      expect(resetQueriesSpy).not.toHaveBeenCalled();

      const nextAdapter = createAdapter();
      harness.rerender({ adapter: nextAdapter });
      expect(resetQueriesSpy).toHaveBeenCalledTimes(1);

      harness.rerender({ adapter: nextAdapter });
      expect(resetQueriesSpy).toHaveBeenCalledTimes(1);

      harness.rerender({ adapter: nextAdapter, hasDatabase: false });
      expect(resetQueriesSpy).toHaveBeenCalledTimes(2);
    } finally {
      harness.cleanup();
      resetQueriesSpy.mockRestore();
    }
  });
});

describe("StudioContextProvider pagination preferences", () => {
  it("persists shared page-size and infinite-scroll preferences across remounts", () => {
    const firstHarness = renderHarness();

    expect(firstHarness.getLatestStudio()?.tablePageSize).toBe(25);
    expect(firstHarness.getLatestStudio()?.isInfiniteScrollEnabled).toBe(false);

    act(() => {
      firstHarness.getLatestStudio()?.setTablePageSize(75);
      firstHarness.getLatestStudio()?.setInfiniteScrollEnabled(true);
    });

    expect(firstHarness.getLatestStudio()?.tablePageSize).toBe(75);
    expect(firstHarness.getLatestStudio()?.isInfiniteScrollEnabled).toBe(true);

    firstHarness.cleanup();

    const secondHarness = renderHarness();

    expect(secondHarness.getLatestStudio()?.tablePageSize).toBe(75);
    expect(secondHarness.getLatestStudio()?.isInfiniteScrollEnabled).toBe(true);

    secondHarness.cleanup();
  });
});

describe("StudioContextProvider navigation preferences", () => {
  it("persists the shared navigation width across remounts", () => {
    const firstHarness = renderHarness();

    expect(firstHarness.getLatestStudio()?.navigationWidth).toBe(192);

    act(() => {
      firstHarness.getLatestStudio()?.setNavigationWidth(320);
    });

    expect(firstHarness.getLatestStudio()?.navigationWidth).toBe(320);

    firstHarness.cleanup();

    const secondHarness = renderHarness();

    expect(secondHarness.getLatestStudio()?.navigationWidth).toBe(320);

    secondHarness.cleanup();
  });
});

describe("StudioContextProvider streams configuration", () => {
  it("exposes the optional streams URL through Studio context", () => {
    const harness = renderHarness({
      streamsUrl: "/api/streams",
    });

    expect(harness.getLatestStudio()?.streamsUrl).toBe("/api/streams");

    harness.cleanup();
  });

  it("strips credentials from the database label before anything can render it", () => {
    const harness = renderHarness({
      databaseLabel:
        "postgresql://admin:s3cr3t@db.example.com:5432/app?api_key=sk_live_123",
      documentTitle: true,
    });
    const studio = harness.getLatestStudio();

    expect(studio?.databaseLabel).toBe("db.example.com:5432/app");
    expect(studio?.documentTitle).toBe(true);
    expect(JSON.stringify(studio?.databaseLabel)).not.toMatch(
      /s3cr3t|api_key|sk_live/,
    );

    harness.cleanup();
  });

  it("leaves the database label and tab title off unless the host opts in", () => {
    const harness = renderHarness();
    const studio = harness.getLatestStudio();

    expect(studio?.databaseLabel).toBeNull();
    expect(studio?.documentTitle).toBe(false);

    harness.cleanup();
  });
});

describe("StudioContextProvider dark mode preferences", () => {
  it("persists explicit theme mode changes across remounts", () => {
    document.documentElement.classList.remove("dark");

    const firstHarness = renderHarness();

    expect(firstHarness.getLatestStudio()?.themeMode).toBe("system");
    expect(firstHarness.getLatestStudio()?.isDarkMode).toBe(false);

    act(() => {
      firstHarness.getLatestStudio()?.setThemeMode("dark");
    });

    expect(firstHarness.getLatestStudio()?.themeMode).toBe("dark");
    expect(firstHarness.getLatestStudio()?.isDarkMode).toBe(true);

    firstHarness.cleanup();

    const secondHarness = renderHarness();

    expect(secondHarness.getLatestStudio()?.themeMode).toBe("dark");
    expect(secondHarness.getLatestStudio()?.isDarkMode).toBe(true);

    secondHarness.cleanup();
  });

  it("resolves system mode from the system color scheme instead of the host dark class", () => {
    document.documentElement.classList.add("dark");

    const harness = renderHarness();

    expect(harness.getLatestStudio()?.themeMode).toBe("system");
    expect(harness.getLatestStudio()?.isDarkMode).toBe(false);

    harness.cleanup();
  });

  it("matches the system color scheme only when themeMode is system", async () => {
    document.documentElement.classList.remove("dark");

    const harness = renderHarness();

    expect(harness.getLatestStudio()?.themeMode).toBe("system");
    expect(harness.getLatestStudio()?.isDarkMode).toBe(false);

    act(() => {
      document.documentElement.classList.add("dark");
    });

    await flush();

    expect(harness.getLatestStudio()?.isDarkMode).toBe(false);

    emitSystemThemeChange(true);

    await waitFor(() => harness.getLatestStudio()?.isDarkMode === true);

    act(() => {
      harness.getLatestStudio()?.setThemeMode("light");
    });

    expect(harness.getLatestStudio()?.themeMode).toBe("light");
    expect(harness.getLatestStudio()?.isDarkMode).toBe(false);

    emitSystemThemeChange(false);

    await flush();

    expect(harness.getLatestStudio()?.themeMode).toBe("light");
    expect(harness.getLatestStudio()?.isDarkMode).toBe(false);

    harness.cleanup();
  });

  it("migrates persisted legacy dark mode state into explicit theme mode", () => {
    window.localStorage.setItem(
      "prisma-studio-ui-state-v1",
      JSON.stringify({
        "s:studio-ui-state": {
          data: {
            id: "studio-ui-state",
            isDarkMode: true,
            isInfiniteScrollEnabled: false,
            isNavigationOpen: true,
            tablePageSize: 25,
          },
          versionKey: "legacy-theme-state",
        },
      }),
    );

    const harness = renderHarness();

    expect(harness.getLatestStudio()?.themeMode).toBe("dark");
    expect(harness.getLatestStudio()?.isDarkMode).toBe(true);

    harness.cleanup();
  });

  it("wraps explicit theme changes in a document-bound view transition when available", () => {
    let usedDocumentThis = false;
    const startViewTransition = vi.fn(function (
      this: unknown,
      update: () => void,
    ) {
      usedDocumentThis = this === document;
      update();

      return {
        finished: Promise.resolve(),
        ready: Promise.resolve(),
        skipTransition: vi.fn(),
        updateCallbackDone: Promise.resolve(),
      };
    });

    Object.defineProperty(document, "startViewTransition", {
      configurable: true,
      value: startViewTransition,
    });

    const harness = renderHarness();

    act(() => {
      harness.getLatestStudio()?.setThemeMode("dark");
    });

    expect(startViewTransition).toHaveBeenCalledTimes(1);
    expect(usedDocumentThis).toBe(true);
    expect(harness.getLatestStudio()?.themeMode).toBe("dark");
    expect(harness.getLatestStudio()?.isDarkMode).toBe(true);

    harness.cleanup();
  });
});

describe("StudioContextProvider host theme mode", () => {
  function storeStudioThemeMode(themeMode: StudioThemeMode) {
    const harness = renderHarness();

    act(() => {
      harness.getLatestStudio()?.setThemeMode(themeMode);
    });
    harness.cleanup();
  }

  function readStoredThemeMode() {
    const harness = renderHarness();
    const themeMode = harness.getLatestStudio()?.themeMode;

    harness.cleanup();

    return themeMode;
  }

  it("uses the host theme mode over the preference stored in Studio", () => {
    storeStudioThemeMode("light");

    const harness = renderHarness({ themeMode: "dark" });

    expect(harness.getLatestStudio()?.themeMode).toBe("dark");
    expect(harness.getLatestStudio()?.isDarkMode).toBe(true);

    harness.rerender({ themeMode: "light" });

    expect(harness.getLatestStudio()?.themeMode).toBe("light");
    expect(harness.getLatestStudio()?.isDarkMode).toBe(false);

    harness.cleanup();
  });

  it("follows system changes when the host selects system, even with a stored override", () => {
    storeStudioThemeMode("light");

    const harness = renderHarness({ themeMode: "system" });

    expect(harness.getLatestStudio()?.isDarkMode).toBe(false);

    emitSystemThemeChange(true);
    expect(harness.getLatestStudio()?.isDarkMode).toBe(true);

    emitSystemThemeChange(false);
    expect(harness.getLatestStudio()?.isDarkMode).toBe(false);

    harness.cleanup();
  });

  it("ignores system changes while the host selects an explicit theme", () => {
    const harness = renderHarness({ themeMode: "light" });

    emitSystemThemeChange(true);

    expect(harness.getLatestStudio()?.themeMode).toBe("light");
    expect(harness.getLatestStudio()?.isDarkMode).toBe(false);

    harness.cleanup();
  });

  it("reports theme changes to the host without storing them in Studio", () => {
    const onThemeModeChange = vi.fn();
    const harness = renderHarness({ onThemeModeChange, themeMode: "light" });

    expect(harness.getLatestStudio()?.isThemeModeLocked).toBe(false);

    act(() => {
      harness.getLatestStudio()?.setThemeMode("dark");
    });

    expect(onThemeModeChange).toHaveBeenCalledExactlyOnceWith("dark");
    expect(harness.getLatestStudio()?.themeMode).toBe("light");
    harness.cleanup();

    expect(readStoredThemeMode()).toBe("system");
  });

  it("sends a pending theme change to a host that took control before it ran", () => {
    let runTransition = () => {};

    Object.defineProperty(document, "startViewTransition", {
      configurable: true,
      value: (update: () => void) => {
        runTransition = update;
      },
    });

    const onThemeModeChange = vi.fn();
    const harness = renderHarness();

    try {
      act(() => {
        harness.getLatestStudio()?.setThemeMode("dark");
      });
      harness.rerender({ onThemeModeChange, themeMode: "light" });
      act(() => {
        runTransition();
      });

      expect(onThemeModeChange).toHaveBeenCalledExactlyOnceWith("dark");
      expect(harness.getLatestStudio()?.themeMode).toBe("light");
    } finally {
      harness.cleanup();
      Reflect.deleteProperty(document, "startViewTransition");
    }

    expect(readStoredThemeMode()).toBe("system");
  });

  it("locks the theme when the host controls it without accepting changes", () => {
    const harness = renderHarness({ themeMode: "dark" });

    expect(harness.getLatestStudio()?.isThemeModeLocked).toBe(true);

    act(() => {
      harness.getLatestStudio()?.setThemeMode("light");
    });

    expect(harness.getLatestStudio()?.themeMode).toBe("dark");
    harness.cleanup();

    expect(readStoredThemeMode()).toBe("system");
  });
});

describe("StudioContextProvider telemetry opt-out", () => {
  it("sends launch telemetry by default", () => {
    const harness = renderHarness();

    act(() => {
      harness.getLatestStudio()?.onEvent({
        name: "studio_launched",
        payload: {
          tableCount: 3,
        },
      });
    });

    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "studio_launched",
        product: "prisma-studio-embedded",
      }),
    );

    harness.cleanup();
  });

  it("skips launch telemetry on CI", () => {
    stdEnvState.isCI = true;
    const harness = renderHarness();

    act(() => {
      harness.getLatestStudio()?.onEvent({
        name: "studio_launched",
        payload: {
          tableCount: 3,
        },
      });
    });

    expect(check).not.toHaveBeenCalled();

    harness.cleanup();
  });

  it("skips launch telemetry when CHECKPOINT_DISABLE=1", () => {
    process.env.CHECKPOINT_DISABLE = "1";

    const harness = renderHarness();

    act(() => {
      harness.getLatestStudio()?.onEvent({
        name: "studio_launched",
        payload: {
          tableCount: 3,
        },
      });
    });

    expect(check).not.toHaveBeenCalled();

    harness.cleanup();
  });
});

describe("StudioContextProvider operation error toasts", () => {
  it("surfaces the operation error message as the toast description", () => {
    const harness = renderHarness();

    const adapterError = new AdapterError("relation does not exist");
    adapterError.adapterSource = "postgresql";
    adapterError.query = { parameters: [], sql: "select 1" };

    act(() => {
      harness.getLatestStudio()?.onEvent({
        name: "studio_operation_error",
        payload: {
          operation: "query",
          query: adapterError.query,
          error: adapterError,
        },
      });
    });

    expect(toastErrorMock).toHaveBeenCalledTimes(1);
    expect(toastErrorMock).toHaveBeenCalledWith(
      '"query" operation failed',
      expect.objectContaining({
        description: "relation does not exist",
      }),
    );

    harness.cleanup();
  });

  it("does not toast for aborted operations", () => {
    const harness = renderHarness();

    const abortError = new AdapterError("The operation was aborted");
    abortError.name = "AbortError";

    act(() => {
      harness.getLatestStudio()?.onEvent({
        name: "studio_operation_error",
        payload: {
          operation: "query",
          query: undefined,
          error: abortError,
        },
      });
    });

    expect(toastErrorMock).not.toHaveBeenCalled();

    harness.cleanup();
  });
});
