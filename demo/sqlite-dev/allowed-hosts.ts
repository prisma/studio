/**
 * The `Host` header values the SQLite demo answers to: localhost, 127.0.0.1,
 * [::1] and the host it listens on, each on its port.
 *
 * Checking Host (not only Origin) stops DNS rebinding: a page on
 * rebind.example re-pointed at 127.0.0.1 sends matching `Host` and `Origin`
 * headers for rebind.example.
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
