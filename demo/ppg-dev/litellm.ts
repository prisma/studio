import {
  buildStudioLlmOutputLimitExceededMessage,
  type StudioLlmRequest,
} from "../../data/llm";

type FetchLike = (
  ...args: Parameters<typeof fetch>
) => ReturnType<typeof fetch>;

export const LITELLM_MAX_TOKENS = 2048;
const LITELLM_MODEL_LIST_LIMIT = 20;

export interface LiteLLMSettings {
  apiKey?: string;
  baseUrl: string;
  model: string;
}

interface LiteLLMChatCompletionResponse {
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?: string | null;
      role?: string;
    };
  }>;
  error?: {
    message?: string;
  };
}

interface LiteLLMModelListResponse {
  data?: Array<{
    id?: string;
  }>;
}

export class LiteLLMOutputLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LiteLLMOutputLimitError";
  }
}

/**
 * Reads the LiteLLM proxy settings from the demo environment. The proxy has
 * no default model, so both the address and the model are required; the key
 * is optional because a proxy can run without authentication.
 */
export function resolveLiteLLMSettings(env: {
  apiBase?: string;
  apiKey?: string;
  model?: string;
}): LiteLLMSettings | null {
  const baseUrl = env.apiBase?.trim() ?? "";
  const model = env.model?.trim() ?? "";

  if (baseUrl.length === 0 || model.length === 0) {
    return null;
  }

  const apiKey = env.apiKey?.trim();

  return {
    ...(apiKey ? { apiKey } : {}),
    baseUrl,
    model,
  };
}

/**
 * Builds a proxy URL from the configured address, which may or may not
 * already end in `/v1`.
 */
export function buildLiteLLMUrl(baseUrl: string, path: string): string {
  const root = baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/, "");

  return `${root}/v1/${path.replace(/^\/+/, "")}`;
}

function redactUrlCredentials(url: string): string {
  try {
    const parsed = new URL(url);

    parsed.username = "";
    parsed.password = "";

    return parsed.toString();
  } catch {
    return url;
  }
}

function buildHeaders(settings: LiteLLMSettings): Record<string, string> {
  return {
    ...(settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {}),
    "content-type": "application/json",
  };
}

async function readJson<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

function isUnknownModelError(status: number, message: string): boolean {
  return (
    (status === 400 || status === 404) &&
    /model/i.test(message) &&
    /(invalid model|not found|does not exist|no such model|unknown model)/i.test(
      message,
    )
  );
}

/**
 * Lists the model names the proxy serves for the configured key, so an
 * unknown-model error can say which names would work.
 */
export async function listLiteLLMModels(args: {
  fetchImplementation?: FetchLike;
  settings: LiteLLMSettings;
}): Promise<string[]> {
  const { fetchImplementation = fetch, settings } = args;
  const response = await fetchImplementation(
    buildLiteLLMUrl(settings.baseUrl, "models"),
    {
      headers: buildHeaders(settings),
      method: "GET",
    },
  );

  if (!response.ok) {
    throw new Error(
      `LiteLLM model list failed (${response.status} ${response.statusText}).`,
    );
  }

  const payload = await readJson<LiteLLMModelListResponse>(response);
  const ids = (payload?.data ?? [])
    .map((model) => model.id?.trim() ?? "")
    .filter((id) => id.length > 0);

  return [...new Set(ids)].sort();
}

async function describeUnknownModel(args: {
  fetchImplementation: FetchLike;
  settings: LiteLLMSettings;
}): Promise<string> {
  const { settings } = args;
  const problem = `The LiteLLM proxy does not serve the model "${settings.model}".`;

  try {
    const models = await listLiteLLMModels(args);

    if (models.length === 0) {
      return `${problem} The proxy lists no models for this key; add one to the proxy config or use a key that can reach one.`;
    }

    const shown = models.slice(0, LITELLM_MODEL_LIST_LIMIT).join(", ");
    const more =
      models.length > LITELLM_MODEL_LIST_LIMIT
        ? ` and ${models.length - LITELLM_MODEL_LIST_LIMIT} more`
        : "";

    return `${problem} Set LITELLM_MODEL to one it serves: ${shown}${more}.`;
  } catch {
    return `${problem} Set LITELLM_MODEL to a model name from the proxy's /v1/models list.`;
  }
}

export async function runLiteLLMLlmRequest(args: {
  fetchImplementation?: FetchLike;
  request: StudioLlmRequest;
  settings: LiteLLMSettings;
}): Promise<string> {
  const { fetchImplementation = fetch, request, settings } = args;
  const url = buildLiteLLMUrl(settings.baseUrl, "chat/completions");
  const httpRequest = {
    body: JSON.stringify({
      // The proxy may route the model to any provider; drop the parameters
      // that provider does not accept instead of failing the request.
      drop_params: true,
      max_tokens: LITELLM_MAX_TOKENS,
      messages: [
        {
          content: request.prompt,
          role: "user",
        },
      ],
      model: settings.model,
    }),
    headers: buildHeaders(settings),
    method: "POST",
  } satisfies RequestInit;

  console.info("[demo][litellm] request", {
    maxTokens: LITELLM_MAX_TOKENS,
    method: httpRequest.method,
    model: settings.model,
    promptLength: request.prompt.length,
    task: request.task,
    url: redactUrlCredentials(url),
  });

  let response: Response;

  try {
    response = await fetchImplementation(url, httpRequest);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    throw new Error(
      `Could not reach the LiteLLM proxy at ${redactUrlCredentials(url)} (${reason}). Check LITELLM_API_BASE and that the proxy is running.`,
    );
  }

  const payload = await readJson<LiteLLMChatCompletionResponse>(response);

  if (!response.ok) {
    const message =
      payload?.error?.message?.trim() ||
      `LiteLLM request failed (${response.status} ${response.statusText}).`;

    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `The LiteLLM proxy rejected the API key (${response.status}): ${message} Check LITELLM_API_KEY.`,
      );
    }

    if (isUnknownModelError(response.status, message)) {
      throw new Error(
        await describeUnknownModel({ fetchImplementation, settings }),
      );
    }

    throw new Error(message);
  }

  if (payload?.choices?.[0]?.finish_reason === "length") {
    throw new LiteLLMOutputLimitError(
      buildStudioLlmOutputLimitExceededMessage({
        maxTokens: LITELLM_MAX_TOKENS,
        provider: "LiteLLM",
      }),
    );
  }

  const content = payload?.choices?.[0]?.message?.content;

  if (!content) {
    throw new Error("LiteLLM response did not include any text content.");
  }

  return content;
}
