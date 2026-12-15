/**
 * Real-browser checks that toasts follow Studio's light and dark theme
 * (PRS-1498).
 *
 * Toasts render outside Studio's main `.ps` root, so they once missed Studio's
 * theme tokens and showed as a white card in dark mode. These tests trigger a
 * real error toast (an invalid SQL query) and a real success toast (copying
 * that query from the Console), then compare the toast's computed colours
 * with Studio's own theme tokens.
 *
 * Nothing is written to the database.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 * Set STUDIO_E2E_SCREENSHOT_DIR to save screenshots of each toast.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  type Browser,
  type BrowserContext,
  chromium,
  type Locator,
  type Page,
} from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

const SCREENSHOT_DIR = process.env.STUDIO_E2E_SCREENSHOT_DIR;
const TOAST_TIMEOUT_MS = 15_000;
const INVALID_SQL = "select * from toast_theme_missing_table";

type Scheme = "dark" | "light";
type Rgb = [number, number, number];

interface ToastColours {
  actionButtonBackground: Rgb | null;
  actionButtonText: Rgb | null;
  background: Rgb;
  border: Rgb;
  description: Rgb | null;
  text: Rgb;
}

interface ThemeTokens {
  border: Rgb;
  popover: Rgb;
  popoverForeground: Rgb;
}

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
let demo: RunningDemo | undefined;
let browser: Browser;
let context: BrowserContext | undefined;

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  browser = await chromium.launch();
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  demo?.stop();
});

afterEach(async () => {
  await context?.close();
  context = undefined;
});

/** Turns off "Match system theme" in the command palette and picks `scheme`. */
async function chooseStudioTheme(page: Page, scheme: Scheme) {
  await page.keyboard.press("ControlOrMeta+k");
  const matchSystem = page.getByRole("switch", { name: "Match system theme" });
  await matchSystem.waitFor();

  if ((await matchSystem.getAttribute("aria-checked")) === "true") {
    await matchSystem.click();
  }

  await page
    .getByRole("radio", {
      name: scheme === "dark" ? "Dark mode" : "Light mode",
    })
    .click();
  await page.keyboard.press("Escape");
  await expect
    .poll(() =>
      page
        .getByTestId("studio-root")
        .evaluate((root) => root.classList.contains("dark")),
    )
    .toBe(scheme === "dark");
}

async function openSqlView(scheme: Scheme): Promise<Page> {
  context = await browser.newContext({
    colorScheme: scheme,
    permissions: ["clipboard-read", "clipboard-write"],
    viewport: { height: 900, width: 1440 },
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/#view=sql&schema=public`);
  await page.locator(".cm-content").waitFor();
  await expect
    .poll(() =>
      page
        .getByTestId("studio-root")
        .evaluate((root) => root.classList.contains("dark")),
    )
    .toBe(scheme === "dark");

  return page;
}

async function showErrorToast(page: Page): Promise<Locator> {
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(INVALID_SQL);
  await page.getByRole("button", { name: "Run SQL" }).click();

  const toast = page.locator('[data-sonner-toast][data-type="error"]');
  await toast.waitFor({ timeout: TOAST_TIMEOUT_MS });
  await expect.poll(() => toast.getAttribute("data-mounted")).toBe("true");

  return toast;
}

/** Opens the failed query in the Console and copies it, which shows a success toast. */
async function showSuccessToast(page: Page): Promise<Locator> {
  const errorToast = await showErrorToast(page);
  await errorToast.getByRole("button", { name: "Console" }).click();
  await page.getByText(INVALID_SQL).first().click();
  await page.getByRole("button", { name: "Copy SQL query" }).click();

  const toast = page.locator('[data-sonner-toast][data-type="success"]');
  await toast.waitFor({ timeout: TOAST_TIMEOUT_MS });
  await expect.poll(() => toast.getAttribute("data-mounted")).toBe("true");

  return toast;
}

/**
 * Resolves any CSS colour (including `oklch()` and `var()` chains) to sRGB by
 * painting it on a canvas, so tokens and computed styles compare exactly.
 */
async function toastColours(toast: Locator): Promise<ToastColours> {
  return await toast.evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const paint = canvas.getContext("2d", { willReadFrequently: true })!;
    const toRgb = (colour: string): [number, number, number] => {
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = "#000";
      paint.fillStyle = colour;
      paint.fillRect(0, 0, 1, 1);
      const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!];
    };
    const style = getComputedStyle(element);
    const button = element.querySelector<HTMLElement>("[data-button]");
    const description =
      element.querySelector<HTMLElement>("[data-description]");

    return {
      actionButtonBackground: button
        ? toRgb(getComputedStyle(button).backgroundColor)
        : null,
      actionButtonText: button ? toRgb(getComputedStyle(button).color) : null,
      background: toRgb(style.backgroundColor),
      border: toRgb(style.borderTopColor),
      description: description
        ? toRgb(getComputedStyle(description).color)
        : null,
      text: toRgb(style.color),
    };
  });
}

/** Studio's own tokens, read from its main root in the active theme. */
async function themeTokens(page: Page): Promise<ThemeTokens> {
  return await page.getByTestId("studio-root").evaluate((root) => {
    const probe = document.createElement("div");
    root.appendChild(probe);
    const resolve = (token: string): [number, number, number] => {
      probe.style.color = `var(${token})`;
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const paint = canvas.getContext("2d", { willReadFrequently: true })!;
      paint.fillStyle = getComputedStyle(probe).color;
      paint.fillRect(0, 0, 1, 1);
      const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!];
    };
    const tokens = {
      border: resolve("--border"),
      popover: resolve("--popover"),
      popoverForeground: resolve("--popover-foreground"),
    };
    probe.remove();
    return tokens;
  });
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
function luminance([r, g, b]: Rgb): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };

  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

/**
 * Moves keyboard focus into the toasts the way a person would (Sonner's Alt+T
 * hotkey, then Tab) until the toast's action button has focus.
 */
async function tabToActionButton(page: Page, toast: Locator) {
  const button = toast.locator("[data-button]");
  await page.keyboard.press("Alt+KeyT");

  for (let presses = 0; presses < 5; presses += 1) {
    if (
      await button.evaluate((element) => element === document.activeElement)
    ) {
      // Sonner fades the focus ring in; measure it once it has settled.
      await button.evaluate((element) =>
        Promise.all(
          element
            .getAnimations()
            .map((animation) => animation.finished.catch(() => undefined)),
        ),
      );
      return button;
    }

    await page.keyboard.press("Tab");
  }

  throw new Error("Tab never reached the toast's action button");
}

/**
 * Contrast between the toast card and the focus ring around `element`: the
 * ring is the zero-offset box-shadow with a spread, painted over the card.
 */
async function focusRingContrast(element: Locator, toast: Locator) {
  const [ring, card] = await Promise.all([
    element.evaluate((node) => {
      const shadows = getComputedStyle(node).boxShadow;
      const pattern =
        /((?:rgba?|oklch|oklab|lab|color)\([^)]*\)|#[0-9a-f]+)\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px/gi;
      const rings = [...shadows.matchAll(pattern)].filter(
        ([, , x, y, blur, spread]) =>
          Number(x) === 0 &&
          Number(y) === 0 &&
          Number(blur) === 0 &&
          Number(spread) > 0,
      );
      return rings.at(-1)?.[1] ?? null;
    }),
    toast.evaluate((node) => getComputedStyle(node).backgroundColor),
  ]);

  expect(ring).not.toBeNull();

  const [painted, background] = await toast.evaluate(
    (_node, [ringColour, cardColour]) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const paint = canvas.getContext("2d", { willReadFrequently: true })!;
      const read = (): [number, number, number] => {
        const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
        return [r!, g!, b!];
      };
      paint.fillStyle = cardColour!;
      paint.fillRect(0, 0, 1, 1);
      const cardRgb = read();
      paint.fillStyle = ringColour!;
      paint.fillRect(0, 0, 1, 1);
      return [read(), cardRgb];
    },
    [ring, card],
  );

  return contrast(painted, background);
}

async function screenshot(page: Page, name: string) {
  if (!SCREENSHOT_DIR) {
    return;
  }

  // Let the toast finish sliding in so the screenshot shows where it rests.
  await page.locator("[data-sonner-toast]").evaluateAll((toasts) =>
    Promise.all(
      toasts.flatMap((toast) =>
        // A toast pushed back by a newer one cancels its transition.
        toast
          .getAnimations()
          .map((animation) => animation.finished.catch(() => undefined)),
      ),
    ),
  );
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`) });
}

function expectThemedToast(colours: ToastColours, tokens: ThemeTokens) {
  expect(colours.background).toEqual(tokens.popover);
  expect(colours.text).toEqual(tokens.popoverForeground);
  expect(colours.border).toEqual(tokens.border);
  expect(colours.description).not.toBeNull();
  expect(contrast(colours.description!, colours.background)).toBeGreaterThan(
    4.5,
  );
}

describe.each<Scheme>(["dark", "light"])("toasts in %s mode", (scheme) => {
  it("shows an error toast in Studio's theme colours", async () => {
    const page = await openSqlView(scheme);
    const toast = await showErrorToast(page);
    const colours = await toastColours(toast);
    const tokens = await themeTokens(page);
    await screenshot(page, `error-toast-${scheme}`);

    expectThemedToast(colours, tokens);
    // The Console action reads as a button on the card: popover-foreground
    // fill with popover-coloured text.
    expect(colours.actionButtonBackground).toEqual(tokens.popoverForeground);
    expect(colours.actionButtonText).toEqual(tokens.popover);

    if (scheme === "dark") {
      expect(luminance(colours.background)).toBeLessThan(0.1);
    } else {
      expect(luminance(colours.background)).toBeGreaterThan(0.8);
    }
  });

  it("shows a success toast in Studio's theme colours", async () => {
    const page = await openSqlView(scheme);
    const toast = await showSuccessToast(page);
    const colours = await toastColours(toast);
    const tokens = await themeTokens(page);
    await screenshot(page, `success-toast-${scheme}`);

    expect(colours.description).toBeNull();
    expect(colours.background).toEqual(tokens.popover);
    expect(colours.text).toEqual(tokens.popoverForeground);
    expect(colours.border).toEqual(tokens.border);
  });

  it("shows visible focus rings on the toast and its action button", async () => {
    const page = await openSqlView(scheme);
    const toast = await showErrorToast(page);
    await toast.hover();
    const button = await tabToActionButton(page, toast);
    await screenshot(page, `error-toast-focus-${scheme}`);

    // WCAG 2.2 asks for 3:1 between a focus indicator and what is next to it.
    expect(await focusRingContrast(button, toast)).toBeGreaterThanOrEqual(3);

    // Shift+Tab goes back to the toast itself, which has its own ring.
    await page.keyboard.press("Shift+Tab");
    await expect
      .poll(() =>
        toast.evaluate((element) => element === document.activeElement),
      )
      .toBe(true);
    await toast.evaluate((element) =>
      Promise.all(
        element
          .getAnimations()
          .map((animation) => animation.finished.catch(() => undefined)),
      ),
    );
    expect(await focusRingContrast(toast, toast)).toBeGreaterThanOrEqual(3);
  });
});

describe("the toaster's Studio wrapper", () => {
  it("comes after Studio's own root and takes no space in the page", async () => {
    const page = await openSqlView("dark");
    const toast = await showErrorToast(page);
    const wrapper = await toast.evaluate((element) => {
      const ps = element.closest(".ps")!;
      const roots = [...document.querySelectorAll(".ps")];
      return {
        display: getComputedStyle(ps).display,
        firstRootTestId: roots[0]?.getAttribute("data-testid") ?? null,
        isDark: ps.classList.contains("dark"),
      };
    });

    // Theme syncing reads the document background from the first `.ps` root.
    expect(wrapper.firstRootTestId).toBe("studio-root");
    expect(wrapper.display).toBe("contents");
    expect(wrapper.isDark).toBe(true);
  });
});

describe("toasts with a theme chosen in Studio", () => {
  it.each<[Scheme, Scheme]>([
    ["light", "dark"],
    ["dark", "light"],
  ])(
    "follow Studio's %s-to-%s choice, not the system setting",
    async (system, chosen) => {
      const page = await openSqlView(system);
      await chooseStudioTheme(page, chosen);
      const toast = await showErrorToast(page);
      const colours = await toastColours(toast);
      const tokens = await themeTokens(page);
      await screenshot(page, `error-toast-studio-${chosen}`);

      expectThemedToast(colours, tokens);

      if (chosen === "dark") {
        expect(luminance(colours.background)).toBeLessThan(0.1);
      } else {
        expect(luminance(colours.background)).toBeGreaterThan(0.8);
      }
    },
  );
});
