import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "ui/index.css"), "utf8");
const darkBlock = /^\.dark \{\n([\s\S]*?)^\}/m.exec(css)?.[1] ?? "";
const darkTokens = new Map(
  [...darkBlock.matchAll(/^ {2}(--[\w-]+):\s*([^;]+);/gm)].map(
    ([, name, value]) => [name, value],
  ),
);

function resolveToken(name: string): string | undefined {
  const value = darkTokens.get(name);
  const reference = /^var\((--[\w-]+)\)$/.exec(value ?? "")?.[1];

  return reference ? resolveToken(reference) : value;
}

// Greys from Prisma Console's dark palette (packages/ui design tokens).
const FOREGROUND = "oklch(0.94 0 0)";
const MUTED_FOREGROUND = "#9fa0a6";
const BORDER = "#34343a";
const POPOVER = "oklch(0.205 0 0)";

describe("dark theme", () => {
  it.each([
    ["--background", "#0e0e0e"],
    ["--canvas", "oklch(0.16 0 0)"],
    ["--sidebar", "oklch(0.19 0 0)"],
    ["--card", "#171717"],
    ["--popover", POPOVER],
    ["--secondary", "#262626"],
    ["--muted", "#262626"],
    ["--accent", "#262626"],
    ["--border", BORDER],
    ["--border-weak", "#29292d"],
    ["--input", BORDER],
    ["--input-background", "#171717"],
    ["--foreground", FOREGROUND],
    ["--card-foreground", FOREGROUND],
    ["--popover-foreground", FOREGROUND],
    ["--accent-foreground", FOREGROUND],
    ["--muted-foreground", MUTED_FOREGROUND],
    ["--code-muted-foreground", MUTED_FOREGROUND],
    ["--primary", FOREGROUND],
    ["--primary-foreground", "#0e0e0e"],
    ["--chart-background", POPOVER],
    ["--chart-grid", BORDER],
    ["--chart-marker-background", "#0e0e0e"],
    ["--chart-marker-border", BORDER],
    ["--chart-tooltip-background", POPOVER],
    ["--chart-tooltip-foreground", FOREGROUND],
    ["--chart-tooltip-muted", MUTED_FOREGROUND],
  ])("uses Console's grey for %s", (token, expected) => {
    expect(resolveToken(token)).toBe(expected);
  });
});
