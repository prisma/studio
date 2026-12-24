import { gunzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { acceptsGzip, createTextAssetResponder } from "./compression";

describe("acceptsGzip", () => {
  it("accepts gzip when the browser lists it", () => {
    expect(acceptsGzip("gzip, deflate, br, zstd")).toBe(true);
    expect(acceptsGzip("GZIP")).toBe(true);
    expect(acceptsGzip("br;q=1.0, gzip;q=0.8")).toBe(true);
    expect(acceptsGzip("*")).toBe(true);
  });

  it("refuses gzip when it is missing or turned off", () => {
    expect(acceptsGzip(null)).toBe(false);
    expect(acceptsGzip("")).toBe(false);
    expect(acceptsGzip("identity")).toBe(false);
    expect(acceptsGzip("br, deflate")).toBe(false);
    expect(acceptsGzip("gzip;q=0")).toBe(false);
    expect(acceptsGzip("gzip;q=0.0, br")).toBe(false);
    expect(acceptsGzip("*;q=0")).toBe(false);
    expect(acceptsGzip("gzip;q=0, *")).toBe(false);
    expect(acceptsGzip("*, gzip;q=0")).toBe(false);
    expect(acceptsGzip("gzip;q=abc")).toBe(false);
  });
});

describe("createTextAssetResponder", () => {
  const headers = {
    "Cache-Control": "no-cache",
    "Content-Type": "application/javascript; charset=utf-8",
  };

  function request(acceptEncoding?: string): Request {
    return new Request("http://localhost/app.js", {
      headers: acceptEncoding ? { "Accept-Encoding": acceptEncoding } : {},
    });
  }

  it("sends gzip bytes that decode to the asset when the browser accepts gzip", async () => {
    const respond = createTextAssetResponder();
    const body = "console.log('studio');\n".repeat(10_000);

    const response = await respond(request("gzip, br"), body, headers);
    const bytes = new Uint8Array(await response.arrayBuffer());

    expect(response.headers.get("Content-Encoding")).toBe("gzip");
    expect(response.headers.get("Vary")).toBe("Accept-Encoding");
    expect(response.headers.get("Content-Type")).toBe(headers["Content-Type"]);
    expect(response.headers.get("Cache-Control")).toBe("no-cache");
    expect(bytes.byteLength).toBeLessThan(body.length / 10);
    expect(gunzipSync(bytes).toString("utf8")).toBe(body);
  });

  it("sends the plain asset when the browser does not accept gzip", async () => {
    const respond = createTextAssetResponder();
    const body = "body { margin: 0 }";

    const response = await respond(request(), body, headers);

    expect(response.headers.get("Content-Encoding")).toBeNull();
    expect(response.headers.get("Vary")).toBe("Accept-Encoding");
    expect(await response.text()).toBe(body);
  });

  it("compresses again after the asset is rebuilt", async () => {
    const respond = createTextAssetResponder();

    await (
      await respond(request("gzip"), "first build", headers)
    ).arrayBuffer();
    const response = await respond(request("gzip"), "second build", headers);
    const bytes = new Uint8Array(await response.arrayBuffer());

    expect(gunzipSync(bytes).toString("utf8")).toBe("second build");
  });

  it("answers requests that arrive together from one compression", async () => {
    const respond = createTextAssetResponder();
    const body = "shared build\n".repeat(1_000);

    const responses = await Promise.all([
      respond(request("gzip"), body, headers),
      respond(request("gzip"), body, headers),
    ]);
    const decoded = await Promise.all(
      responses.map(async (response) =>
        gunzipSync(new Uint8Array(await response.arrayBuffer())).toString(
          "utf8",
        ),
      ),
    );

    expect(decoded).toEqual([body, body]);
  });
});
