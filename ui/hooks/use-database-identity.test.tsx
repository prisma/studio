import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type DatabaseIdentity,
  formatDocumentTitle,
  useDatabaseDocumentTitle,
  useDatabaseIdentity,
} from "./use-database-identity";

interface StudioMockValue {
  adapter?: { capabilities?: { sqlDialect?: string } };
  databaseLabel: string | null;
  documentTitle: boolean;
}

interface IntrospectionMockValue {
  data: { databaseName?: string };
  hasResolvedIntrospection: boolean;
}

const useStudioMock = vi.fn<() => StudioMockValue>();
const useIntrospectionMock = vi.fn<() => IntrospectionMockValue>();

vi.mock("../studio/context", () => ({
  useStudio: () => useStudioMock(),
}));

vi.mock("./use-introspection", () => ({
  useIntrospection: () => useIntrospectionMock(),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let identity: DatabaseIdentity | null = null;

function Probe() {
  identity = useDatabaseIdentity();
  useDatabaseDocumentTitle();

  return null;
}

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => {
    root.render(<Probe />);
  });
}

describe("useDatabaseIdentity", () => {
  beforeEach(() => {
    document.title = "Host page";
    identity = null;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useStudioMock.mockReturnValue({
      adapter: { capabilities: { sqlDialect: "postgresql" } },
      databaseLabel: null,
      documentTitle: false,
    });
    useIntrospectionMock.mockReturnValue({
      data: { databaseName: "app_dev" },
      hasResolvedIntrospection: true,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("falls back to the database name from introspection", () => {
    render();

    expect(identity).toEqual({
      databaseName: "app_dev",
      engine: "PostgreSQL",
      label: "app_dev",
    });
  });

  it("prefers the label the embedding host passes", () => {
    useStudioMock.mockReturnValue({
      adapter: { capabilities: { sqlDialect: "postgresql" } },
      databaseLabel: "Acme / production",
      documentTitle: false,
    });

    render();

    expect(identity?.label).toBe("Acme / production");
    expect(identity?.databaseName).toBe("app_dev");
  });

  it("has nothing to show before introspection resolves and without a host label", () => {
    useIntrospectionMock.mockReturnValue({
      data: {},
      hasResolvedIntrospection: false,
    });

    render();

    expect(identity).toBeNull();
  });

  it("ignores placeholder introspection data after a failed first load", () => {
    useIntrospectionMock.mockReturnValue({
      data: { databaseName: "stale" },
      hasResolvedIntrospection: false,
    });

    render();

    expect(identity).toBeNull();
  });

  it("removes invisible and direction-override characters from the reported name", () => {
    useStudioMock.mockReturnValue({
      databaseLabel: null,
      documentTitle: false,
    });
    useIntrospectionMock.mockReturnValue({
      data: { databaseName: "\u202Eved-dorp\u200B" },
      hasResolvedIntrospection: true,
    });

    render();

    expect(identity?.label).toBe("ved-dorp");
    expect(identity?.databaseName).toBe("ved-dorp");
  });

  it.each([
    ["a family emoji", "👨\u200D👩\u200D👧 prod"],
    ["full-width letters", "Ａｃｍｅ Ｐｒｏｄ"],
    ["Persian with a zero-width non-joiner", "می\u200Cخواهم"],
  ])("shows a reported name with %s as written", (_name, databaseName) => {
    useStudioMock.mockReturnValue({
      databaseLabel: null,
      documentTitle: false,
    });
    useIntrospectionMock.mockReturnValue({
      data: { databaseName },
      hasResolvedIntrospection: true,
    });

    render();

    expect(identity?.label).toBe(databaseName);
  });

  it("follows a change of database", () => {
    render();
    expect(identity?.label).toBe("app_dev");

    useIntrospectionMock.mockReturnValue({
      data: { databaseName: "app_staging" },
      hasResolvedIntrospection: true,
    });
    render();

    expect(identity?.label).toBe("app_staging");
  });
});

describe("useDatabaseDocumentTitle", () => {
  beforeEach(() => {
    document.title = "Host page";
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useIntrospectionMock.mockReturnValue({
      data: { databaseName: "app_dev" },
      hasResolvedIntrospection: true,
    });
  });

  afterEach(() => {
    container.remove();
    vi.clearAllMocks();
  });

  it("leaves the tab title to the host unless asked", () => {
    useStudioMock.mockReturnValue({
      databaseLabel: null,
      documentTitle: false,
    });

    render();

    expect(document.title).toBe("Host page");
    act(() => {
      root.unmount();
    });
  });

  it("names the database in the tab title and restores the host title on unmount", () => {
    useStudioMock.mockReturnValue({
      databaseLabel: "db.example.com:5432/app",
      documentTitle: true,
    });

    render();

    expect(document.title).toBe("app · db.example.com:5432 · Prisma Studio");

    act(() => {
      root.unmount();
    });

    expect(document.title).toBe("Host page");
  });

  it("restores the right title when two Studios on one page unmount in any order", () => {
    const first = createRoot(document.createElement("div"));
    const second = createRoot(document.createElement("div"));

    useStudioMock.mockReturnValue({
      databaseLabel: "first-db",
      documentTitle: true,
    });
    act(() => {
      first.render(<Probe />);
    });
    expect(document.title).toBe("first-db · Prisma Studio");

    useStudioMock.mockReturnValue({
      databaseLabel: "second-db",
      documentTitle: true,
    });
    act(() => {
      second.render(<Probe />);
    });
    expect(document.title).toBe("second-db · Prisma Studio");

    act(() => {
      first.unmount();
    });
    expect(document.title).toBe("second-db · Prisma Studio");

    act(() => {
      second.unmount();
    });
    expect(document.title).toBe("Host page");
  });

  it("updates the tab title when the database changes", () => {
    useStudioMock.mockReturnValue({
      databaseLabel: null,
      documentTitle: true,
    });

    render();
    expect(document.title).toBe("app_dev · Prisma Studio");

    useIntrospectionMock.mockReturnValue({
      data: { databaseName: "app_staging" },
      hasResolvedIntrospection: true,
    });
    render();

    expect(document.title).toBe("app_staging · Prisma Studio");
    act(() => {
      root.unmount();
    });
    expect(document.title).toBe("Host page");
  });
});

describe("formatDocumentTitle", () => {
  it.each([
    // The database name leads, so narrow tabs show the part that differs.
    [
      "localhost:39831/template1",
      "template1 · localhost:39831 · Prisma Studio",
    ],
    ["db.example.com:5432/app", "app · db.example.com:5432 · Prisma Studio"],
    ["db.example.com/app", "app · db.example.com · Prisma Studio"],
    ["[::1]:5432/app", "app · [::1]:5432 · Prisma Studio"],
    ["localhost/app", "app · localhost · Prisma Studio"],
    // Anything else is the host's own wording or a bare name: kept as is.
    ["template1", "template1 · Prisma Studio"],
    ["dev.db", "dev.db · Prisma Studio"],
    ["Acme / production", "Acme / production · Prisma Studio"],
    ["acme/production", "acme/production · Prisma Studio"],
    [
      "Staging (db.example.com:5432/app)",
      "Staging (db.example.com:5432/app) · Prisma Studio",
    ],
  ])("titles %s as %s", (label, title) => {
    expect(formatDocumentTitle(label)).toBe(title);
  });
});
