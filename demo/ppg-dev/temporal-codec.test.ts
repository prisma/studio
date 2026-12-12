import { afterEach, describe, expect, it, vi } from "vitest";

import {
  callCodec,
  collectEncodedPayloads,
  decodePayloadsInPlace,
  type RawTemporalPayload,
} from "./temporal-codec";

function payload(encoding: string, data: string): RawTemporalPayload {
  return {
    data: Buffer.from(data),
    metadata: { encoding: Buffer.from(encoding) },
  };
}

function wirePayload(encoding: string, data?: string) {
  return {
    ...(data !== undefined
      ? { data: Buffer.from(data).toString("base64") }
      : {}),
    metadata: {
      encoding: Buffer.from(encoding).toString("base64"),
    },
  };
}

const config = { authorization: "Bearer token", endpoint: "http://codec/" };

describe("Temporal codec client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("finds the payloads a codec wrote at any depth and skips plain ones", () => {
    const encrypted = payload("binary/encrypted", "sealed");
    const history = [
      {
        activityTaskScheduledEventAttributes: {
          input: { payloads: [payload("json/plain", "{}"), encrypted] },
        },
      },
    ];

    expect(collectEncodedPayloads(history)).toEqual([encrypted]);
  });

  it("replaces encoded payloads in place and sends only the sealed singleton bytes", async () => {
    const encrypted = payload("binary/encrypted", "sealed");
    const plain = payload("json/plain", '"us-east"');
    const root = { memo: { fields: { customer: encrypted, region: plain } } };
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(
        Response.json({
          payloads: [wirePayload("json/plain", '"Ada"')],
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await decodePayloadsInPlace(config, "default", root);

    expect(result).toEqual({ decoded: 1, encoded: 0 });
    expect(Buffer.from(encrypted.data!).toString()).toBe('"Ada"');
    expect(Buffer.from(plain.data!).toString()).toBe('"us-east"');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://codec/decode",
      expect.objectContaining({
        headers: expect.objectContaining({
          authorization: "Bearer token",
          "x-namespace": "default",
        }) as unknown,
        redirect: "error",
      }),
    );

    const recordedInit = fetchMock.mock.calls[0]?.[1];
    const sentBody = JSON.parse(String(recordedInit?.body)) as {
      payloads: Array<{ data?: string; metadata?: Record<string, string> }>;
    };
    expect(sentBody).toEqual({
      payloads: [wirePayload("binary/encrypted", "sealed")],
    });
  });

  it("decodes each original payload list separately while preserving positions and unencoded siblings", async () => {
    const plainArg = payload("json/plain", '{"step":0}');
    const workflowInput = payload("binary/encrypted", "wf-arg-1");
    const signalArg = payload("binary/encrypted", "sig-arg-0");
    const memoField = payload("binary/encrypted", "memo-0");
    const root = {
      history: [
        {
          workflowExecutionStartedEventAttributes: {
            input: { payloads: [plainArg, workflowInput] },
          },
        },
        {
          workflowExecutionSignaledEventAttributes: {
            input: { payloads: [signalArg] },
          },
        },
      ],
      memo: { fields: { customer: memoField } },
    };

    const recordedRequests: Array<
      Array<{ data?: string; metadata?: Record<string, string> }>
    > = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as {
        payloads: Array<{ data?: string; metadata?: Record<string, string> }>;
      };
      recordedRequests.push(parsed.payloads);

      return Promise.resolve(
        Response.json({
          payloads: parsed.payloads.map((entry, idx) => {
            const enc = Buffer.from(
              entry.metadata?.encoding ?? "",
              "base64",
            ).toString("utf8");
            if (enc === "json/plain") {
              return entry;
            }
            const raw = Buffer.from(entry.data ?? "", "base64").toString(
              "utf8",
            );
            return wirePayload("json/plain", JSON.stringify(`${raw}@${idx}`));
          }),
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await decodePayloadsInPlace(config, "default", root);

    expect(result).toEqual({ decoded: 3, encoded: 0 });
    expect(recordedRequests).toHaveLength(3);
    // List 1 preserves plain sibling at index 0 and sealed arg at index 1.
    expect(recordedRequests[0]).toEqual([
      wirePayload("json/plain", '{"step":0}'),
      wirePayload("binary/encrypted", "wf-arg-1"),
    ]);
    // List 2 starts at index 0 in its own request.
    expect(recordedRequests[1]).toEqual([
      wirePayload("binary/encrypted", "sig-arg-0"),
    ]);
    // Singleton memo field is decoded as its own 1-element unit.
    expect(recordedRequests[2]).toEqual([
      wirePayload("binary/encrypted", "memo-0"),
    ]);
    expect(Buffer.from(workflowInput.data!).toString()).toBe('"wf-arg-1@1"');
    expect(Buffer.from(signalArg.data!).toString()).toBe('"sig-arg-0@0"');
    expect(Buffer.from(memoField.data!).toString()).toBe('"memo-0@0"');
  });

  it("counts only payloads that are no longer sealed as decoded", async () => {
    const encrypted = payload("binary/encrypted", "still-sealed");
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            payloads: [wirePayload("binary/encrypted", "still-sealed")],
          }),
        ),
      ),
    );

    const result = await decodePayloadsInPlace(config, "default", [encrypted]);

    expect(result).toEqual({ decoded: 0, encoded: 1 });
  });

  it("validates every codec reply before using any payload and allows valid empty data", async () => {
    const encrypted = payload("binary/encrypted", "sealed");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json({ payloads: [{}] }))),
    );

    const decodeResult = await decodePayloadsInPlace(config, "default", [
      encrypted,
    ]);

    expect(decodeResult.decoded).toBe(0);
    expect(decodeResult.encoded).toBe(1);
    expect(decodeResult.error).toBeDefined();
    expect(Buffer.from(encrypted.data!).toString()).toBe("sealed");

    await expect(
      callCodec(config, "encode", "default", [payload("json/plain", "1")]),
    ).rejects.toThrow();

    // Invalid base64 in data is also rejected before mutating anything.
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            payloads: [
              {
                data: "not!valid!base64",
                metadata: {
                  encoding: Buffer.from("json/plain").toString("base64"),
                },
              },
            ],
          }),
        ),
      ),
    );

    const badBase64Result = await decodePayloadsInPlace(config, "default", [
      encrypted,
    ]);
    expect(badBase64Result.decoded).toBe(0);
    expect(badBase64Result.encoded).toBe(1);
    expect(badBase64Result.error).toContain("base64");
    expect(Buffer.from(encrypted.data!).toString()).toBe("sealed");

    // Valid payload with empty/omitted data (e.g. binary/null) succeeds.
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            payloads: [wirePayload("binary/null")],
          }),
        ),
      ),
    );

    const emptyDataResult = await decodePayloadsInPlace(config, "default", [
      encrypted,
    ]);
    expect(emptyDataResult).toEqual({ decoded: 1, encoded: 0 });
    expect(encrypted.data?.length).toBe(0);
  });

  it("allows an encoder to pack multiple payloads into fewer payloads while keeping decode count strict", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            payloads: [wirePayload("binary/encrypted", "packed")],
          }),
        ),
      ),
    );

    const encoded = await callCodec(config, "encode", "default", [
      payload("json/plain", '"a"'),
      payload("json/plain", '"b"'),
    ]);

    expect(encoded).toHaveLength(1);
    expect(Buffer.from(encoded[0]!.data!).toString()).toBe("packed");

    // Decode still requires matching count for the list.
    await expect(
      callCodec(config, "decode", "default", [
        payload("binary/encrypted", "a"),
        payload("binary/encrypted", "b"),
      ]),
    ).rejects.toThrow("returned 1 payloads for 2");
  });

  it("rejects redirected codec responses", async () => {
    const redirectedResponse = {
      json: () =>
        Promise.resolve({ payloads: [wirePayload("json/plain", '"Ada"')] }),
      ok: true,
      redirected: true,
      status: 200,
      url: "https://other.example/decode",
    } as unknown as Response;

    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(redirectedResponse)),
    );

    await expect(
      callCodec(config, "encode", "default", [
        payload("json/plain", '"secret"'),
      ]),
    ).rejects.toThrow("redirected");
  });

  it("leaves payloads encoded and reports the error when the Codec Server fails", async () => {
    const encrypted = payload("binary/encrypted", "sealed");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("no", { status: 401 }))),
    );

    const result = await decodePayloadsInPlace(config, "default", [encrypted]);

    expect(result).toEqual({
      decoded: 0,
      encoded: 1,
      error: "the codec server answered 401 to decode",
    });
    expect(Buffer.from(encrypted.data!).toString()).toBe("sealed");
  });

  it("counts encoded payloads and calls nothing when no Codec Server is set", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await decodePayloadsInPlace(undefined, "default", [
      payload("binary/encrypted", "sealed"),
      payload("json/plain", "{}"),
    ]);

    expect(result).toEqual({ decoded: 0, encoded: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts URL-safe Base64 in codec replies while keeping length and padding checks strict", async () => {
    const encrypted = payload("binary/encrypted", "sealed");
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            payloads: [
              {
                data: "_w==",
                metadata: {
                  encoding: Buffer.from("binary/plain").toString("base64url"),
                },
              },
            ],
          }),
        ),
      ),
    );

    const okResult = await decodePayloadsInPlace(config, "default", [
      encrypted,
    ]);

    expect(okResult).toEqual({ decoded: 1, encoded: 0 });
    expect(Array.from(encrypted.data!)).toEqual([0xff]);
    expect(Buffer.from(encrypted.metadata!.encoding!).toString("utf8")).toBe(
      "binary/plain",
    );

    // Reject bad padding and mixed alphabets.
    for (const badData of ["_w=", "a", "ab+c_d=="]) {
      const target = payload("binary/encrypted", "sealed");
      vi.stubGlobal(
        "fetch",
        vi.fn(() =>
          Promise.resolve(
            Response.json({
              payloads: [
                {
                  data: badData,
                  metadata: {
                    encoding: Buffer.from("binary/plain").toString("base64url"),
                  },
                },
              ],
            }),
          ),
        ),
      );

      const badResult = await decodePayloadsInPlace(config, "default", [
        target,
      ]);
      expect(badResult.decoded).toBe(0);
      expect(badResult.encoded).toBe(1);
      expect(badResult.error).toContain("base64");
      expect(Buffer.from(target.data!).toString()).toBe("sealed");
    }
  });

  it("round-trips a packed payload list that expands on decode while keeping singleton fields strict", async () => {
    const argA = payload("json/plain", '"alpha"');
    const argB = payload("json/plain", '{"count":2}');

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body)) as {
          payloads: Array<{ data?: string; metadata?: Record<string, string> }>;
        };
        if (url.endsWith("/encode")) {
          return Promise.resolve(
            Response.json({
              payloads: [
                wirePayload("binary/packed", JSON.stringify(parsed.payloads)),
              ],
            }),
          );
        }
        const packedRaw = Buffer.from(
          parsed.payloads[0]?.data ?? "",
          "base64",
        ).toString("utf8");
        const unpacked = JSON.parse(packedRaw) as Array<{
          data?: string;
          metadata?: Record<string, string>;
        }>;
        return Promise.resolve(Response.json({ payloads: unpacked }));
      }),
    );

    const packedList = await callCodec(config, "encode", "default", [
      argA,
      argB,
    ]);
    expect(packedList).toHaveLength(1);

    const root = {
      history: [
        {
          workflowExecutionStartedEventAttributes: {
            input: { payloads: packedList },
          },
        },
      ],
    };

    const decodeResult = await decodePayloadsInPlace(config, "default", root);
    expect(decodeResult).toEqual({ decoded: 1, encoded: 0 });
    expect(packedList).toHaveLength(2);
    expect(Buffer.from(packedList[0]!.data!).toString()).toBe('"alpha"');
    expect(Buffer.from(packedList[1]!.data!).toString()).toBe('{"count":2}');

    // A singleton field must still reject expansion to multiple payloads.
    const packedSingleton: RawTemporalPayload = {
      data: Buffer.from(
        JSON.stringify([
          wirePayload("json/plain", '"alpha"'),
          wirePayload("json/plain", '"beta"'),
        ]),
      ),
      metadata: { encoding: Buffer.from("binary/packed") },
    };
    const originalSingletonData = Buffer.from(packedSingleton.data!).toString();
    const singletonResult = await decodePayloadsInPlace(config, "default", {
      memo: { fields: { customer: packedSingleton } },
    });
    expect(singletonResult.decoded).toBe(0);
    expect(singletonResult.encoded).toBe(1);
    expect(singletonResult.error).toContain("returned 2 payloads for 1");
    expect(Buffer.from(packedSingleton.data!).toString()).toBe(
      originalSingletonData,
    );
  });

  it("leaves all original payloads unchanged when a later decode request fails", async () => {
    const workflowInput = payload("binary/encrypted", "wf-secret");
    const signalInput = payload("binary/encrypted", "sig-secret");
    const root = {
      history: [
        {
          workflowExecutionStartedEventAttributes: {
            input: { payloads: [workflowInput] },
          },
        },
        {
          workflowExecutionSignaledEventAttributes: {
            input: { payloads: [signalInput] },
          },
        },
      ],
    };

    let callNumber = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        callNumber += 1;
        if (callNumber === 1) {
          return Promise.resolve(
            Response.json({
              payloads: [wirePayload("json/plain", '"decoded-wf"')],
            }),
          );
        }
        return Promise.resolve(new Response("unavailable", { status: 503 }));
      }),
    );

    const result = await decodePayloadsInPlace(config, "default", root, {
      concurrency: 1,
    });

    expect(result).toEqual({
      decoded: 0,
      encoded: 2,
      error: "the codec server answered 503 to decode",
    });
    expect(Buffer.from(workflowInput.data!).toString()).toBe("wf-secret");
    expect(
      Buffer.from(workflowInput.metadata!.encoding!).toString("utf8"),
    ).toBe("binary/encrypted");
    expect(Buffer.from(signalInput.data!).toString()).toBe("sig-secret");
    expect(Buffer.from(signalInput.metadata!.encoding!).toString("utf8")).toBe(
      "binary/encrypted",
    );
  });

  it("enforces an overall decode time budget and preserves original payloads on expiration", async () => {
    const first = payload("binary/encrypted", "unit-1");
    const second = payload("binary/encrypted", "unit-2");
    const third = payload("binary/encrypted", "unit-3");
    const root = {
      history: [
        { a: { payloads: [first] } },
        { b: { payloads: [second] } },
        { c: { payloads: [third] } },
      ],
    };

    let abortedRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => {
              resolve(
                Response.json({
                  payloads: [wirePayload("json/plain", '"slow"')],
                }),
              );
            }, 60);
            init?.signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                abortedRequests += 1;
                reject(
                  init.signal?.reason instanceof Error
                    ? init.signal.reason
                    : new Error("aborted"),
                );
              },
              { once: true },
            );
          }),
      ),
    );

    const result = await decodePayloadsInPlace(config, "default", root, {
      budgetMs: 80,
      concurrency: 1,
    });

    expect(result.decoded).toBe(0);
    expect(result.encoded).toBe(3);
    expect(result.error).toContain("timed out");
    expect(abortedRequests).toBeGreaterThanOrEqual(1);
    expect(Buffer.from(first.data!).toString()).toBe("unit-1");
    expect(Buffer.from(second.data!).toString()).toBe("unit-2");
    expect(Buffer.from(third.data!).toString()).toBe("unit-3");
  });

  it("enforces the default concurrency limit of 4 in-flight codec requests", async () => {
    const units = Array.from({ length: 5 }, (_, index) => ({
      payloads: [payload("binary/encrypted", `unit-${index}`)],
    }));
    const root = { history: units };

    const deferreds: Array<{ resolve: (res: Response) => void }> = [];
    let inFlight = 0;
    let maxInFlight = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return new Promise<Response>((resolve) => {
          deferreds.push({
            resolve: (res) => {
              inFlight -= 1;
              resolve(res);
            },
          });
        });
      }),
    );

    const decodePromise = decodePayloadsInPlace(config, "default", root);

    // Flush microtasks so the initial workers dispatch their requests.
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
    }

    expect(deferreds).toHaveLength(4);
    expect(maxInFlight).toBe(4);

    // Releasing one in-flight request lets the fifth request start.
    deferreds[0]!.resolve(
      Response.json({ payloads: [wirePayload("json/plain", '"ok-0"')] }),
    );
    await vi.waitFor(() => {
      expect(deferreds).toHaveLength(5);
    });
    expect(maxInFlight).toBe(4);

    for (let i = 1; i < 5; i += 1) {
      deferreds[i]!.resolve(
        Response.json({ payloads: [wirePayload("json/plain", `"ok-${i}"`)] }),
      );
    }

    const result = await decodePromise;
    expect(result).toEqual({ decoded: 5, encoded: 0 });
  });

  it("applies large expanded codec replies without argument-spread limits and preserves array identity", async () => {
    const originalPayloads = [payload("binary/packed", "many")];
    const root = { input: { payloads: originalPayloads } };
    const expandedCount = 150_000;
    const wireEntry = wirePayload("json/plain", "1");

    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            payloads: Array.from({ length: expandedCount }, () => wireEntry),
          }),
        ),
      ),
    );

    const result = await decodePayloadsInPlace(config, "default", root);
    expect(result.error).toBeUndefined();
    expect(result.decoded).toBe(1);
    expect(result.encoded).toBe(0);
    expect(root.input.payloads).toBe(originalPayloads);
    expect(root.input.payloads).toHaveLength(expandedCount);
    expect(Buffer.from(root.input.payloads[0]!.data!).toString()).toBe("1");
    expect(
      Buffer.from(root.input.payloads[expandedCount - 1]!.data!).toString(),
    ).toBe("1");
  });

  it("rejects a single payload whose serialized codec request exceeds 4 MiB before calling fetch", async () => {
    const oversized = {
      data: Buffer.alloc(3_200_000, 0x61), // ~4.27 MiB in base64
      metadata: { encoding: Buffer.from("binary/encrypted") },
    };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      callCodec(config, "decode", "default", [oversized]),
    ).rejects.toThrow(/exceeds the .* Codec Server limit/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enforces the 4 MiB Codec Server limit on exact serialized UTF-8 request bodies including envelope and escaped metadata", async () => {
    const fourMiB = 4 * 1024 * 1024;
    // Construct two payloads that individually fit under 4 MiB, with multi-byte
    // and escaped metadata keys so raw .length underestimates serialized bytes,
    // and together exceed 4 MiB.
    const bigData = Buffer.alloc(1_572_000, 0x42); // 2,096,000 base64 chars (~2.00 MiB)
    const unicodeMetaKey = `${"🚀".repeat(500)}"quote"\\slash`;
    const itemA: RawTemporalPayload = {
      data: bigData,
      metadata: {
        encoding: Buffer.from("binary/encrypted"),
        [unicodeMetaKey]: Buffer.from("value-a"),
      },
    };
    const itemB: RawTemporalPayload = {
      data: bigData,
      metadata: {
        encoding: Buffer.from("binary/encrypted"),
        [unicodeMetaKey]: Buffer.from("value-b"),
      },
    };

    const requestByteSizes: number[] = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const bodyStr = String(init?.body ?? "");
      requestByteSizes.push(Buffer.byteLength(bodyStr, "utf8"));
      const parsed = JSON.parse(bodyStr) as { payloads: unknown[] };
      return Promise.resolve(
        Response.json({
          payloads: parsed.payloads.map((_, i) =>
            wirePayload("json/plain", `"ok-${i}"`),
          ),
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const decoded = await callCodec(config, "decode", "default", [
      itemA,
      itemB,
    ]);
    expect(decoded).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requestByteSizes.every((size) => size <= fourMiB)).toBe(true);
  });
});
