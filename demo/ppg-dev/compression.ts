import { gzip } from "node:zlib";

/**
 * The dev bundle is unminified with an inline source map (about 35 MB), so
 * sending it uncompressed makes the first load slow over a remote preview.
 * Gzip shrinks it about five times.
 */
export function acceptsGzip(acceptEncoding: string | null): boolean {
  if (!acceptEncoding) {
    return false;
  }

  let gzipQuality: number | null = null;
  let wildcardQuality: number | null = null;

  for (const entry of acceptEncoding.split(",")) {
    const [name = "", ...params] = entry.split(";");
    const coding = name.trim().toLowerCase();
    const qualityParam = params
      .map((param) => param.trim().toLowerCase())
      .find((param) => param.startsWith("q="));
    const quality =
      qualityParam === undefined ? 1 : Number(qualityParam.slice(2));

    if (coding === "gzip") {
      gzipQuality = quality;
    } else if (coding === "*") {
      wildcardQuality = quality;
    }
  }

  // An explicit gzip entry wins over the wildcard. NaN counts as refused.
  const quality = gzipQuality ?? wildcardQuality;

  return quality !== null && quality > 0;
}

/**
 * Answers with the asset gzipped when the browser accepts it. Compression runs
 * off the main thread so it never stalls other requests, and the result is
 * shared until the asset text changes, so each build is compressed once.
 */
export function createTextAssetResponder() {
  let source: string | null = null;
  let compressed: Promise<Uint8Array<ArrayBuffer>> | null = null;

  return async (
    request: Request,
    body: string,
    headers: Record<string, string>,
  ): Promise<Response> => {
    if (!acceptsGzip(request.headers.get("Accept-Encoding"))) {
      return new Response(body, {
        headers: { ...headers, Vary: "Accept-Encoding" },
      });
    }

    if (compressed === null || source !== body) {
      source = body;
      compressed = new Promise((resolve, reject) => {
        gzip(body, (error, result) => {
          if (error) {
            reject(error);
          } else {
            resolve(new Uint8Array(result));
          }
        });
      });
    }

    return new Response(await compressed, {
      headers: {
        ...headers,
        "Content-Encoding": "gzip",
        Vary: "Accept-Encoding",
      },
    });
  };
}
