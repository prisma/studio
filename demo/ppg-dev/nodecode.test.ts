import { describe, expect, it, vi } from "vitest";

import {
  NODECODE_DEMO_MODEL,
  NODECODE_MAX_TOKENS,
  NODECODE_REASONING_EFFORT,
  NodecodeOutputLimitError,
  runNodecodeLlmRequest,
} from "./nodecode";

type FetchLike = (
  ...args: Parameters<typeof fetch>
) => ReturnType<typeof fetch>;

describe("runNodecodeLlmRequest", () => {
  it("calls Nodecode's OpenAI-compatible endpoint and returns the first text choice", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() => {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content:
                    '{"filters":[{"column":"email","operator":"ilike","value":"%abba%"}]}',
                  role: "assistant",
                },
              },
            ],
          }),
          {
            headers: {
              "content-type": "application/json",
            },
            status: 200,
          },
        ),
      );
    });

    const responseText = await runNodecodeLlmRequest({
      apiKey: " sk-nc-test ",
      fetchImplementation,
      request: {
        prompt: "Filter rows where email contains abba",
        task: "table-filter",
      },
    });

    expect(responseText).toContain('"column":"email"');
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    expect(fetchImplementation).toHaveBeenCalledWith(
      "https://api.nodecode.ai/v1/chat/completions",
      expect.any(Object),
    );

    const requestInit = fetchImplementation.mock.calls[0]?.[1];

    expect(requestInit?.method).toBe("POST");
    expect(requestInit?.body).toBe(
      JSON.stringify({
        max_tokens: NODECODE_MAX_TOKENS,
        messages: [
          {
            content: "Filter rows where email contains abba",
            role: "user",
          },
        ],
        model: NODECODE_DEMO_MODEL,
        reasoning_effort: NODECODE_REASONING_EFFORT,
      }),
    );

    const headers = new Headers(requestInit?.headers);

    expect(headers.get("authorization")).toBe("Bearer sk-nc-test");
    expect(headers.get("content-type")).toBe("application/json");
  });

  it("logs request metadata without leaking the API key or prompt", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() => {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: '{"filters":[]}',
                  role: "assistant",
                },
              },
            ],
          }),
          {
            headers: {
              "content-type": "application/json",
            },
            status: 200,
          },
        ),
      );
    });
    const consoleInfoSpy = vi
      .spyOn(console, "info")
      .mockImplementation(() => undefined);

    await runNodecodeLlmRequest({
      apiKey: "sk-nc-secret",
      fetchImplementation,
      request: {
        prompt: "Filter rows where email contains abba",
        task: "table-filter",
      },
    });

    expect(consoleInfoSpy).toHaveBeenCalledWith("[demo][nodecode] request", {
      maxTokens: NODECODE_MAX_TOKENS,
      method: "POST",
      model: NODECODE_DEMO_MODEL,
      promptLength: 37,
      task: "table-filter",
      url: "https://api.nodecode.ai/v1/chat/completions",
    });

    consoleInfoSpy.mockRestore();
  });

  it("surfaces Nodecode API errors", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() => {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            error: {
              message: "Invalid or missing API key.",
            },
          }),
          {
            headers: {
              "content-type": "application/json",
            },
            status: 401,
            statusText: "Unauthorized",
          },
        ),
      );
    });

    await expect(
      runNodecodeLlmRequest({
        apiKey: "sk-nc-bad",
        fetchImplementation,
        request: {
          prompt: "Generate a SQL query",
          task: "sql-generation",
        },
      }),
    ).rejects.toThrow("Invalid or missing API key.");
  });

  it("falls back to HTTP status when an error response is not JSON", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() => {
      return Promise.resolve(
        new Response("<html>Bad Gateway</html>", {
          headers: {
            "content-type": "text/html",
          },
          status: 502,
          statusText: "Bad Gateway",
        }),
      );
    });

    await expect(
      runNodecodeLlmRequest({
        apiKey: "sk-nc-test",
        fetchImplementation,
        request: {
          prompt: "Generate a SQL query",
          task: "sql-generation",
        },
      }),
    ).rejects.toThrow("Nodecode request failed (502 Bad Gateway).");
  });

  it("surfaces an explicit error when Nodecode hits the output token limit", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() => {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "length",
                message: {
                  content: "```json\n{",
                  role: "assistant",
                },
              },
            ],
          }),
          {
            headers: {
              "content-type": "application/json",
            },
            status: 200,
          },
        ),
      );
    });

    await expect(
      runNodecodeLlmRequest({
        apiKey: "sk-nc-test",
        fetchImplementation,
        request: {
          prompt: "Visualize this SQL result",
          task: "sql-visualization",
        },
      }),
    ).rejects.toThrow(NodecodeOutputLimitError);
  });

  it("throws when Nodecode returns no text content", async () => {
    const fetchImplementation = vi.fn<FetchLike>(() => {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: "   ",
                  role: "assistant",
                },
              },
            ],
          }),
          {
            headers: {
              "content-type": "application/json",
            },
            status: 200,
          },
        ),
      );
    });

    await expect(
      runNodecodeLlmRequest({
        apiKey: "sk-nc-test",
        fetchImplementation,
        request: {
          prompt: "Recommend indexes",
          task: "query-insights",
        },
      }),
    ).rejects.toThrow("Nodecode response did not include any text content.");
  });
});
