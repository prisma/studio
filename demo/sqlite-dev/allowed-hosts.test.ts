import { describe, expect, it } from "vitest";

import { getAllowedHosts } from "./allowed-hosts";

describe("getAllowedHosts", () => {
  it("allows the loopback names and the listen host on the demo's port", () => {
    expect([...getAllowedHosts("127.0.0.1", 4330)].sort()).toEqual([
      "127.0.0.1:4330",
      "[::1]:4330",
      "localhost:4330",
    ]);
  });

  it("adds a custom listen host", () => {
    expect(getAllowedHosts("studio.test", 4330).has("studio.test:4330")).toBe(
      true,
    );
  });

  it("matches the Host header browsers send on port 80, which has no port", () => {
    const allowed = getAllowedHosts("127.0.0.1", 80);

    expect(allowed.has("localhost")).toBe(true);
    expect(allowed.has("127.0.0.1")).toBe(true);
    expect(allowed.has("[::1]")).toBe(true);
  });

  it("brackets an IPv6 listen host the way browsers send it", () => {
    expect(getAllowedHosts("::1", 4330).has("[::1]:4330")).toBe(true);
    expect(getAllowedHosts("fe80::1", 4330).has("[fe80::1]:4330")).toBe(true);
  });

  it("does not allow other host names", () => {
    const allowed = getAllowedHosts("127.0.0.1", 4330);

    expect(allowed.has("rebind.example:4330")).toBe(false);
    expect(allowed.has("localhost:4331")).toBe(false);
    expect(allowed.has("localhost")).toBe(false);
  });
});
