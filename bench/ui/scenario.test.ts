import { describe, expect, it, vi } from "vitest";

import { sendOnSchedule } from "./scenario";

function busy(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // Holds the thread, as a starved benchmark process would be held up.
  }
}

describe("sendOnSchedule", () => {
  it("sends every input before the page has handled the first, and resolves once it has handled them all", async () => {
    // A busy page: no input is handled until the test says so.
    const handle: (() => void)[] = [];
    let resolved = false;
    const sending = sendOnSchedule(
      10,
      1,
      () => new Promise<void>((resolve) => handle.push(resolve)),
    ).then(() => {
      resolved = true;
    });

    // A sender that waited for each input would stop at the first. The
    // timeout only ends that failure; nothing here depends on speed.
    await vi.waitFor(() => expect(handle).toHaveLength(10), {
      timeout: 2_000,
    });
    for (const resolve of handle.slice(0, 9)) {
      resolve();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resolved).toBe(false);

    handle[9]!();
    await sending;
    expect(resolved).toBe(true);
  });

  it("reports how late the latest input went out when the sender was held up", async () => {
    let sent = 0;

    const lateMs = await sendOnSchedule(5, 10, () => {
      sent += 1;
      // The second input holds the sender for 40 ms, so the third, due at
      // 20 ms, goes out at least 20 ms late, even if the timer for the
      // second fires early. The last is only about 10 ms late.
      if (sent === 2) {
        busy(40);
      }
      return Promise.resolve();
    });

    expect(lateMs).toBeGreaterThanOrEqual(20);
  });
});
