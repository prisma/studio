import { gzipSync } from "node:zlib";

/**
 * The dev bundle is unminified with an inline source map (about 35 MB), so
 * sending it uncompressed makes the first load slow over a remote preview.
 * Gzip shrinks it about five times.
 */
export function acceptsGzip(acceptEncoding: string | null): boolean {
  if (!acceptEncoding) {
    return false;
  }

  return acceptEncoding.split(",").some((entry) => {
    const [name = "", ...params] = entry.split(";");
    const coding = name.trim().toLowerCase();

    if (coding !== "gzip" && coding !== "*") {
      return false;
    }

    const quality = params
      .map((param) => param.trim().toLowerCase())
      .find((param) => param.startsWith("q="));

    return quality === undefined || Number(quality.slice(2)) > 0;
  });
}

/**
 * Answers with the asset gzipped when the browser accepts it. The gzip bytes
 * are kept until the asset text changes, so each build is compressed once.
 */
export function createTextAssetResponder() {
  let source: string | null = null;
  let compressed: Uint8Array<ArrayBuffer> | null = null;

  return (
    request: Request,
    body: string,
    headers: Record<string, string>,
  ): Response => {
    if (!acceptsGzip(request.headers.get("Accept-Encoding"))) {
      return new Response(body, {
        headers: { ...headers, Vary: "Accept-Encoding" },
      });
    }

    if (compressed === null || source !== body) {
      compressed = gzipSync(body);
      source = body;
    }

    return new Response(compressed, {
      headers: {
        ...headers,
        "Content-Encoding": "gzip",
        Vary: "Accept-Encoding",
      },
    });
  };
}
