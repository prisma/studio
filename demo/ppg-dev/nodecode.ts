import {
  buildStudioLlmOutputLimitExceededMessage,
  type StudioLlmRequest,
} from "../../data/llm";

type FetchLike = (
  ...args: Parameters<typeof fetch>
) => ReturnType<typeof fetch>;

export const NODECODE_DEMO_MODEL = "nodecode-cyber-v1";
const NODECODE_API_URL = "https://api.nodecode.ai/v1/chat/completions";
export const NODECODE_MAX_TOKENS = 2048;
export const NODECODE_REASONING_EFFORT = "none";

interface NodecodeChatCompletionResponse {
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

export class NodecodeOutputLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NodecodeOutputLimitError";
  }
}

export async function runNodecodeLlmRequest(args: {
  apiKey: string;
  fetchImplementation?: FetchLike;
  request: StudioLlmRequest;
}): Promise<string> {
  const { apiKey, fetchImplementation = fetch, request } = args;
  const httpRequest = {
    body: JSON.stringify({
      max_tokens: NODECODE_MAX_TOKENS,
      messages: [
        {
          content: request.prompt,
          role: "user",
        },
      ],
      model: NODECODE_DEMO_MODEL,
      reasoning_effort: NODECODE_REASONING_EFFORT,
    }),
    headers: {
      authorization: `Bearer ${apiKey.trim()}`,
      "content-type": "application/json",
    },
    method: "POST",
  } satisfies RequestInit;

  console.info("[demo][nodecode] request", {
    maxTokens: NODECODE_MAX_TOKENS,
    method: httpRequest.method,
    model: NODECODE_DEMO_MODEL,
    promptLength: request.prompt.length,
    task: request.task,
    url: NODECODE_API_URL,
  });

  const response = await fetchImplementation(NODECODE_API_URL, httpRequest);
  let payload: NodecodeChatCompletionResponse | null = null;

  try {
    payload = (await response.json()) as NodecodeChatCompletionResponse;
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const statusLabel = response.statusText
      ? `${response.status} ${response.statusText}`
      : String(response.status);

    throw new Error(
      payload?.error?.message?.trim() ||
        `Nodecode request failed (${statusLabel}).`,
    );
  }

  if (payload?.choices?.[0]?.finish_reason === "length") {
    throw new NodecodeOutputLimitError(
      buildStudioLlmOutputLimitExceededMessage({
        maxTokens: NODECODE_MAX_TOKENS,
        provider: "Nodecode",
      }),
    );
  }

  const content = payload?.choices?.[0]?.message?.content;

  if (!content || content.trim().length === 0) {
    throw new Error("Nodecode response did not include any text content.");
  }

  return content;
}
