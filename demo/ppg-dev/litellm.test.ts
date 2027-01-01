import { describe, expect, it, vi } from "vitest";

import {
  buildLiteLLMUrl,
  listLiteLLMModels,
  LITELLM_MAX_TOKENS,
  LiteLLMOutputLimitError,
  resolveLiteLLMSettings,
  runLiteLLMLlmRequest,
} from "./litellm";

type FetchLike = (
  ...args: Parameters<typeof fetch>
) => ReturnType<typeof fetch>;

const SETTINGS = {
  apiKey: "sk-litellm-test",
  baseUrl: "http://localhost:4000",
  model: "gpt-4.1-mini",
};

function jsonResponse(
  body: unknown,
  init: { status?: number; statusText?: string } = {},
): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      "content-type": "application/json",
    },
    status: init.status ?? 200,
    statusText: init.statusText,
  });
}

function completion(content: string, finishReason = "stop"): Response {
  return jsonResponse({
    choices: [
      {
        finish_reason: finishReason,
        message: {
          content,
          role: "assistant",
        },
      },
    ],
  });
}

describe("resolveLiteLLMSettings", () => {
  it("returns null until both the proxy address and the model are set", () => {
    expect(resolveLiteLLMSettings({})).toBeNull();
    expect(
      resolveLiteLLMSettings({ apiBase: "http://localhost:4000" }),
    ).toBeNull();
    expect(resolveLiteLLMSettings({ model: "gpt-4.1-mini" })).toBeNull();
    expect(
      resolveLiteLLMSettings({ apiBase: "  ", model: "gpt-4.1-mini" }),
    ).toBeNull();
  });

  it("trims the values and leaves the key out when it is blank", () => {
    expect(
      resolveLiteLLMSettings({
        apiBase: " http://localhost:4000 ",
        apiKey: "  ",
        model: " gpt-4.1-mini ",
      }),
    ).toEqual({
      baseUrl: "http://localhost:4000",
      model: "gpt-4.1-mini",
    });
  });

  it("keeps the key when it is set", () => {
    expect(
      resolveLiteLLMSettings({
        apiBase: "http://localhost:4000",
        apiKey: "sk-litellm-test",
        model: "gpt-4.1-mini",
      }),
    ).toEqual(SETTINGS);
  });
});

describe("buildLiteLLMUrl", () => {
  it.each([
    "http://localhost:4000",
    "http://localhost:4000/",
    "http://localhost:4000/v1",
    "http://localhost:4000/v1/",
  ])("builds the same endpoint from %s", (baseUrl) => {
    expect(buildLiteLLMUrl(baseUrl, "chat/completions")).toBe(
      "http://localhost:4000/v1/chat/completions",
    );
  });

  it("keeps a path prefix in front of /v1", () => {
    expect(
      buildLiteLLMUrl("https://gateway.example.com/litellm/v1", "models"),
    ).toBe("https://gateway.example.com/litellm/v1/models");
  });
});

describe("runLiteLLMLlmRequest", () => {
  it("calls the proxy's chat completions endpoint with the configured model", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() =>
      Promise.resolve(
        completion(
          '{"filters":[{"column":"email","operator":"ilike","value":"%abba%"}]}',
        ),
      ),
    );

    const responseText = await runLiteLLMLlmRequest({
      fetchImplementation,
      request: {
        prompt: "Filter rows where email contains abba",
        task: "table-filter",
      },
      settings: SETTINGS,
    });

    expect(responseText).toContain('"column":"email"');
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    expect(fetchImplementation).toHaveBeenCalledWith(
      "http://localhost:4000/v1/chat/completions",
      expect.any(Object),
    );

    const requestInit = fetchImplementation.mock.calls[0]?.[1];

    expect(requestInit?.method).toBe("POST");
    expect(requestInit?.body).toBe(
      JSON.stringify({
        drop_params: true,
        max_tokens: LITELLM_MAX_TOKENS,
        messages: [
          {
            content: "Filter rows where email contains abba",
            role: "user",
          },
        ],
        model: "gpt-4.1-mini",
      }),
    );

    const headers = new Headers(requestInit?.headers);

    expect(headers.get("authorization")).toBe("Bearer sk-litellm-test");
    expect(headers.get("content-type")).toBe("application/json");
  });

  it("sends no authorization header when the proxy runs without a key", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() =>
      Promise.resolve(completion("select 1;")),
    );

    await runLiteLLMLlmRequest({
      fetchImplementation,
      request: {
        prompt: "Generate a SQL query",
        task: "sql-generation",
      },
      settings: {
        baseUrl: "http://localhost:4000",
        model: "gpt-4.1-mini",
      },
    });

    const headers = new Headers(
      fetchImplementation.mock.calls[0]?.[1]?.headers,
    );

    expect(headers.has("authorization")).toBe(false);
  });

  it("logs request metadata without leaking the key, the prompt or URL credentials", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() =>
      Promise.resolve(completion('{"filters":[]}')),
    );
    const consoleInfoSpy = vi
      .spyOn(console, "info")
      .mockImplementation(() => undefined);

    await runLiteLLMLlmRequest({
      fetchImplementation,
      request: {
        prompt: "Filter rows where email contains abba",
        task: "table-filter",
      },
      settings: {
        ...SETTINGS,
        baseUrl: "https://user:secret@gateway.example.com",
      },
    });

    expect(consoleInfoSpy).toHaveBeenCalledWith("[demo][litellm] request", {
      maxTokens: LITELLM_MAX_TOKENS,
      method: "POST",
      model: "gpt-4.1-mini",
      promptLength: 37,
      task: "table-filter",
      url: "https://gateway.example.com/v1/chat/completions",
    });
    expect(JSON.stringify(consoleInfoSpy.mock.calls)).not.toContain(
      "sk-litellm-test",
    );

    consoleInfoSpy.mockRestore();
  });

  it("explains a rejected key and points at LITELLM_API_KEY", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() =>
      Promise.resolve(
        jsonResponse(
          {
            error: {
              message:
                "Authentication Error, Invalid proxy server token passed.",
            },
          },
          { status: 401, statusText: "Unauthorized" },
        ),
      ),
    );

    await expect(
      runLiteLLMLlmRequest({
        fetchImplementation,
        request: {
          prompt: "Generate a SQL query",
          task: "sql-generation",
        },
        settings: { ...SETTINGS, apiKey: "sk-wrong" },
      }),
    ).rejects.toThrow(
      "The LiteLLM proxy rejected the API key (401): Authentication Error, Invalid proxy server token passed. Check LITELLM_API_KEY.",
    );
  });

  it("lists the models the proxy serves when the configured model is unknown", async () => {
    const fetchImplementation = vi.fn<FetchLike>((input) => {
      if (String(input).endsWith("/v1/models")) {
        return Promise.resolve(
          jsonResponse({
            data: [
              { id: "gpt-4.1-mini" },
              { id: "gemini-2.5-flash" },
              { id: "gpt-4.1-mini" },
            ],
          }),
        );
      }

      return Promise.resolve(
        jsonResponse(
          {
            error: {
              message:
                "/chat/completions: Invalid model name passed in model=gpt-4.1-mni. Call `/v1/models` to view available models for your key.",
            },
          },
          { status: 400, statusText: "Bad Request" },
        ),
      );
    });

    await expect(
      runLiteLLMLlmRequest({
        fetchImplementation,
        request: {
          prompt: "Generate a SQL query",
          task: "sql-generation",
        },
        settings: { ...SETTINGS, model: "gpt-4.1-mni" },
      }),
    ).rejects.toThrow(
      'The LiteLLM proxy does not serve the model "gpt-4.1-mni". Set LITELLM_MODEL to one it serves: gemini-2.5-flash, gpt-4.1-mini.',
    );

    const modelListInit = fetchImplementation.mock.calls[1]?.[1];

    expect(fetchImplementation.mock.calls[1]?.[0]).toBe(
      "http://localhost:4000/v1/models",
    );
    expect(new Headers(modelListInit?.headers).get("authorization")).toBe(
      "Bearer sk-litellm-test",
    );
  });

  it("still explains an unknown model when the model list cannot be read", async () => {
    const fetchImplementation = vi.fn<FetchLike>((input) => {
      if (String(input).endsWith("/v1/models")) {
        return Promise.resolve(
          jsonResponse({}, { status: 500, statusText: "Server Error" }),
        );
      }

      return Promise.resolve(
        jsonResponse(
          { error: { message: "Invalid model name passed in model=nope." } },
          { status: 400, statusText: "Bad Request" },
        ),
      );
    });

    await expect(
      runLiteLLMLlmRequest({
        fetchImplementation,
        request: { prompt: "Generate a chart", task: "sql-visualization" },
        settings: { ...SETTINGS, model: "nope" },
      }),
    ).rejects.toThrow(
      `The LiteLLM proxy does not serve the model "nope". Set LITELLM_MODEL to a model name from the proxy's /v1/models list.`,
    );
  });

  it("surfaces other proxy errors as they are", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() =>
      Promise.resolve(
        jsonResponse(
          { error: { message: "RateLimitError: quota exceeded for this key" } },
          { status: 429, statusText: "Too Many Requests" },
        ),
      ),
    );

    await expect(
      runLiteLLMLlmRequest({
        fetchImplementation,
        request: { prompt: "Generate a SQL query", task: "sql-generation" },
        settings: SETTINGS,
      }),
    ).rejects.toThrow("RateLimitError: quota exceeded for this key");
  });

  it("falls back to the status when an error response is not JSON", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() =>
      Promise.resolve(
        new Response("<html>Bad Gateway</html>", {
          status: 502,
          statusText: "Bad Gateway",
        }),
      ),
    );

    await expect(
      runLiteLLMLlmRequest({
        fetchImplementation,
        request: { prompt: "Generate a SQL query", task: "sql-generation" },
        settings: SETTINGS,
      }),
    ).rejects.toThrow("LiteLLM request failed (502 Bad Gateway).");
  });

  it("explains when the proxy cannot be reached", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() =>
      Promise.reject(new TypeError("fetch failed")),
    );

    await expect(
      runLiteLLMLlmRequest({
        fetchImplementation,
        request: { prompt: "Generate a SQL query", task: "sql-generation" },
        settings: SETTINGS,
      }),
    ).rejects.toThrow(
      "Could not reach the LiteLLM proxy at http://localhost:4000/v1/chat/completions (fetch failed). Check LITELLM_API_BASE and that the proxy is running.",
    );
  });

  it("surfaces an explicit error when the model hits the output token limit", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() =>
      Promise.resolve(completion("```json\n{", "length")),
    );

    const result = runLiteLLMLlmRequest({
      fetchImplementation,
      request: { prompt: "Generate a chart", task: "sql-visualization" },
      settings: SETTINGS,
    });

    await expect(result).rejects.toBeInstanceOf(LiteLLMOutputLimitError);
    await expect(result).rejects.toThrow(
      "LiteLLM stopped because it reached the configured output limit of 2048 tokens before finishing the response.",
    );
  });

  it("rejects a response without text content", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() =>
      Promise.resolve(
        jsonResponse({
          choices: [
            {
              finish_reason: "stop",
              message: { content: null, role: "assistant" },
            },
          ],
        }),
      ),
    );

    await expect(
      runLiteLLMLlmRequest({
        fetchImplementation,
        request: { prompt: "Generate a SQL query", task: "sql-generation" },
        settings: SETTINGS,
      }),
    ).rejects.toThrow("LiteLLM response did not include any text content.");
  });
});

describe("listLiteLLMModels", () => {
  it("returns the sorted, de-duplicated model names", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() =>
      Promise.resolve(
        jsonResponse({
          data: [{ id: "b-model" }, { id: "a-model" }, { id: "b-model" }, {}],
        }),
      ),
    );

    await expect(
      listLiteLLMModels({ fetchImplementation, settings: SETTINGS }),
    ).resolves.toEqual(["a-model", "b-model"]);
  });
});
