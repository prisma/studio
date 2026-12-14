/**
 * The `Host` header values the SQLite demo answers to: localhost, 127.0.0.1,
 * [::1] and the host it listens on, each on its port.
 *
 * The demo checks `Host` as well as `Origin`: it only answers requests
 * addressed to one of these names.
 */
export function getAllowedHosts(host: string, port: number): Set<string> {
  return new Set(
    [host, "localhost", "127.0.0.1", "[::1]"].map((name) =>
      toAuthority(name, port),
    ),
  );
}

/**
 * Writes `name:port` the way a browser sends it in `Host`: IPv6 addresses in
 * brackets, and no port for HTTP's default port 80.
 */
function toAuthority(name: string, port: number): string {
  const bracketed =
    name.includes(":") && !name.startsWith("[") ? `[${name}]` : name;

  return new URL(`http://${bracketed}:${port}`).host;
}
