import { formatDatabaseLabel } from "../../data/database-label";

export interface DemoConfig {
  ai: {
    enabled: boolean;
  };
  bootId: string;
  database: {
    /** `false` when the demo leaves the tab title to the page, like an embedding host. */
    documentTitle?: false;
    enabled: boolean;
    /** Credential-free label from `formatDatabaseLabel`, e.g. `localhost:51214/template1`. */
    label?: string;
  };
  queries: {
    enabled: boolean;
  };
  seededAt?: string;
  streams?: {
    url: string;
  };
  temporal?: {
    address?: string;
    url: string;
  };
}

const TRUE_ENV_VALUES = new Set(["1", "true", "yes", "on"]);
const FALSE_ENV_VALUES = new Set(["0", "false", "no", "off"]);

function parseOptionalBooleanEnv(
  value: string | undefined,
): boolean | undefined {
  const normalized = value?.trim().toLowerCase();

  if (!normalized) {
    return undefined;
  }

  if (TRUE_ENV_VALUES.has(normalized)) {
    return true;
  }

  if (FALSE_ENV_VALUES.has(normalized)) {
    return false;
  }

  return undefined;
}

/**
 * Whether the demo page URL asks to render Studio under `React.StrictMode`
 * (`?strict=1`). Off by default so the demo matches production rendering.
 */
export function isDemoStrictModeRequested(search: string): boolean {
  return (
    parseOptionalBooleanEnv(
      new URLSearchParams(search).get("strict") ?? undefined,
    ) ?? false
  );
}

export function resolveDemoAiEnabled(args: {
  aiApiNetworkApiKey?: string;
  anthropicApiKey?: string;
  envValue?: string;
  orcaRouterApiKey?: string;
}): boolean {
  const hasConfiguredProvider =
    (args.anthropicApiKey?.trim().length ?? 0) > 0 ||
    (args.orcaRouterApiKey?.trim().length ?? 0) > 0 ||
    (args.aiApiNetworkApiKey?.trim().length ?? 0) > 0;

  if (!hasConfiguredProvider) {
    return false;
  }

  return parseOptionalBooleanEnv(args.envValue) ?? true;
}

export function resolveDemoAiProvider(args: {
  aiApiNetworkApiKey: string;
  anthropicApiKey: string;
  orcaRouterApiKey: string;
}): "aiapi-network" | "anthropic" | "orcarouter" {
  if (args.orcaRouterApiKey.trim().length > 0) return "orcarouter";
  if (args.anthropicApiKey.trim().length > 0) return "anthropic";
  if (args.aiApiNetworkApiKey.trim().length > 0) return "aiapi-network";
  return "anthropic";
}

/**
 * The label the demo passes to Studio as its host label (`STUDIO_DEMO_DATABASE_LABEL`).
 * Unset: the connection URL. Empty: no host label, so Studio shows the name the
 * database reports. Anything else: that text. Always cleaned on the server, as
 * embedders should, so no credentials reach the browser.
 */
export function resolveDemoDatabaseLabel(args: {
  connectionString: string | null;
  envValue?: string;
}): string | null {
  return formatDatabaseLabel(args.envValue ?? args.connectionString);
}

/** Whether Studio may name the database in the tab title (`STUDIO_DEMO_DOCUMENT_TITLE`, default on). */
export function resolveDemoDocumentTitle(
  envValue: string | undefined,
): boolean {
  return parseOptionalBooleanEnv(envValue) ?? true;
}

export function buildDemoConfig(args: {
  aiEnabled: boolean;
  bootId: string;
  databaseEnabled: boolean;
  databaseLabel?: string | null;
  documentTitle?: boolean;
  queryInsightsEnabled?: boolean;
  seededAt?: string | null;
  streamsUrl?: string;
  temporalAddress?: string;
  temporalUrl?: string;
}): DemoConfig {
  const {
    aiEnabled,
    bootId,
    databaseEnabled,
    databaseLabel,
    documentTitle = true,
    queryInsightsEnabled = databaseEnabled,
    seededAt,
    streamsUrl,
    temporalAddress,
    temporalUrl,
  } = args;

  return {
    ai: {
      enabled: aiEnabled,
    },
    bootId,
    database: {
      ...(documentTitle ? {} : { documentTitle: false as const }),
      enabled: databaseEnabled,
      ...(databaseEnabled && databaseLabel ? { label: databaseLabel } : {}),
    },
    queries: {
      enabled: queryInsightsEnabled,
    },
    ...(seededAt
      ? {
          seededAt,
        }
      : {}),
    ...(streamsUrl
      ? {
          streams: {
            url: streamsUrl,
          },
        }
      : {}),
    ...(temporalUrl
      ? {
          temporal: {
            ...(temporalAddress ? { address: temporalAddress } : {}),
            url: temporalUrl,
          },
        }
      : {}),
  };
}
