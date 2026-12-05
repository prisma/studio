// Throwaway: proves the test check fails. Never merge.
import { expect, it } from "vitest";

it("fails on purpose to prove CI catches failing tests", () => {
  expect(1 + 1).toBe(3);
});
