import {
  buildStudioLlmOutputLimitExceededMessage,
  type StudioLlmRequest,
} from "../../data/llm";

type FetchLike = (
  ...args: Parameters<typeof fetch>
) => ReturnType<typeof fetch>;

export const AI_API_DEMO_MODEL = "deepseek-v4.1-flash";
const AI_API_URL = "https://api.aiapi.network/v1/chat/completions";
export const AI_API_MAX_TOKENS = 2048;

interface AiApiChatCompletionResponse {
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

export class AiApiOutputLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiApiOutputLimitError";
  }
}

export async function runAiApiLlmRequest(args: {
  apiKey: string;
  fetchImplementation?: FetchLike;
  request: StudioLlmRequest;
}): Promise<string> {
  const { apiKey, fetchImplementation = fetch, request } = args;
  const httpRequest = {
    body: JSON.stringify({
      max_tokens: AI_API_MAX_TOKENS,
      messages: [
        {
          content: request.prompt,
          role: "user",
        },
      ],
      model: AI_API_DEMO_MODEL,
      // Reasoning tokens would count towards max_tokens and can use it up.
      reasoning_effort: "none",
    }),
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    method: "POST",
  } satisfies RequestInit;

  console.info("[demo][aiapi-network] request", {
    maxTokens: AI_API_MAX_TOKENS,
    method: httpRequest.method,
    model: AI_API_DEMO_MODEL,
    promptLength: request.prompt.length,
    task: request.task,
    url: AI_API_URL,
  });

  const response = await fetchImplementation(AI_API_URL, httpRequest);

  if (!response.ok) {
    // A proxy in front of the API can answer with HTML or an empty body.
    const errorPayload = (await response
      .json()
      .catch(() => null)) as AiApiChatCompletionResponse | null;

    throw new Error(
      errorPayload?.error?.message ??
        `AI API request failed (${response.status} ${response.statusText}).`,
    );
  }

  const payload = (await response.json()) as AiApiChatCompletionResponse;

  if (payload.choices?.[0]?.finish_reason === "length") {
    throw new AiApiOutputLimitError(
      buildStudioLlmOutputLimitExceededMessage({
        maxTokens: AI_API_MAX_TOKENS,
        provider: "AI API",
      }),
    );
  }

  const content = payload.choices?.[0]?.message?.content;

  if (!content) {
    throw new Error("AI API response did not include any text content.");
  }

  return content;
}
