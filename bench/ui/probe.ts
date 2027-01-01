/**
 * Measurement probe for one page.
 *
 * In the page (installed before any Studio code runs):
 * - long tasks from the Long Tasks API (tasks over 50 ms on the main thread);
 * - input-to-next-paint latency for every pointer click, key press and wheel
 *   step: from the input event's timestamp to the first task after the next
 *   frame (requestAnimationFrame, then a MessageChannel message). This is the
 *   span Interaction to Next Paint measures, without its 16 ms reporting
 *   floor and 8 ms rounding. A click counts from `pointerdown` to the frame
 *   after `click`, so it includes the time between pressing and releasing;
 * - the frame in which selected elements first appear;
 * - when a scenario asks, the duration of every frame in its window: the gap
 *   between consecutive requestAnimationFrame timestamps (see frames.ts), and
 *   the display's refresh interval on the idle page.
 *
 * Every wait in the page also has a deadline outside it, so a page that stops
 * painting frames fails the scenario instead of hanging the run.
 *
 * Over the Chrome DevTools Protocol:
 * - main-thread busy time (`Performance.getMetrics` TaskDuration and parts);
 * - bytes and number of data requests (fetch/XHR, failed ones included) and
 *   bytes of other resources.
 */
import type { CDPSession, Page } from "playwright";

import { refreshIntervalFromFrames } from "./frames";
import { blockingTimeMs } from "./stats";

export interface ProbeSelectors {
  firstRow: string;
  schemaNode: string;
  sidebarTable: string;
}

/** Elements whose first paint after page load the probe records. */
export type MarkName = "firstRow" | "sidebarTable";

export interface Interaction {
  type: "click" | "key" | "wheel";
  /** Page time of the input event (pointerdown for a click). */
  start: number;
  /** Input timestamp to the first task after the next frame, in ms. */
  latencyMs: number;
}

export interface WindowResult {
  /** Wall time from `begin()` (or navigation start) to `end()`, in ms. */
  durationMs: number;
  longTasksMs: number[];
  maxLongTaskMs: number;
  totalBlockingTimeMs: number;
  /** Main-thread busy time (all tasks), in ms. */
  mainThreadMs: number;
  scriptMs: number;
  layoutMs: number;
  styleMs: number;
  interactions: Interaction[];
  /**
   * Gaps between consecutive frames painted from `begin({ frames: true })`
   * until `stopFrames()`, in ms. Empty when frames were not recorded.
   */
  frameDurationsMs: number[];
  dataRequests: number;
  dataBytes: number;
  otherBytes: number;
  domNodes: number;
  /**
   * Page time (ms since navigation start) after the frame each element was
   * first painted in. Set from page load; `begin()` doesn't reset them.
   */
  marks: Partial<Record<MarkName, number>>;
  /** Page time `begin()` was called (0 for a navigation window). */
  startedAt: number;
}

interface CdpMetrics {
  LayoutDuration: number;
  RecalcStyleDuration: number;
  ScriptDuration: number;
  TaskDuration: number;
}

interface InPageState {
  /** Timestamps of the frames recorded in the window. */
  frames: number[];
  interactions: Interaction[];
  longTasks: Array<{ duration: number; startTime: number }>;
  /** False when the browser can't report long tasks. */
  longTasksObserved: boolean;
  marks: Partial<Record<MarkName, number>>;
}

declare global {
  interface Window {
    __studioBench?: {
      reset(recordFrames: boolean): number | Promise<number>;
      read(): InPageState;
      idleFrames(count: number, timeoutMs: number): Promise<number[]>;
      stopFrames(): Promise<void>;
      waitForQuiet(
        quietFrames: number,
        timeoutMs: number,
      ): Promise<number | null>;
      waitForSelector(selector: string, timeoutMs: number): Promise<number>;
      waitForTextChange(
        selector: string,
        previous: string,
        timeoutMs: number,
      ): Promise<number>;
    };
  }
}

/**
 * Runs in the page before any other script. Kept self-contained: Playwright
 * serialises it with `Function.prototype.toString`.
 */
function installInPageProbe(selectors: ProbeSelectors): void {
  const state: InPageState = {
    frames: [],
    interactions: [],
    longTasks: [],
    longTasksObserved: false,
    marks: {},
  };

  // Called in a frame callback: runs once that frame is painted, as the
  // first task after it (tasks queued before it still run first).
  const afterThisFrame = (callback: () => void) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => callback();
    channel.port2.postMessage(undefined);
  };
  // Called anywhere else: runs once the next frame is painted.
  const afterNextPaint = (callback: () => void) => {
    requestAnimationFrame(() => afterThisFrame(callback));
  };

  // Without the Long Tasks API, `Probe.end()` fails the scenario rather than
  // report no long tasks. A browser without it leaves `longtask` out of the
  // supported types, and its observe() only warns.
  try {
    if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          state.longTasks.push({
            duration: entry.duration,
            startTime: entry.startTime,
          });
        }
      }).observe({ buffered: true, type: "longtask" });
      state.longTasksObserved = true;
    }
  } catch {
    // No PerformanceObserver at all.
  }

  let pointerStart: number | null = null;

  const record = (type: Interaction["type"], start: number) => {
    afterNextPaint(() => {
      state.interactions.push({
        latencyMs: performance.now() - start,
        start,
        type,
      });
    });
  };

  window.addEventListener(
    "pointerdown",
    (event) => {
      pointerStart = event.timeStamp;
    },
    { capture: true },
  );
  window.addEventListener(
    "click",
    (event) => {
      record("click", pointerStart ?? event.timeStamp);
      pointerStart = null;
    },
    { capture: true },
  );
  window.addEventListener(
    "keydown",
    (event) => record("key", event.timeStamp),
    { capture: true },
  );
  // A wheel step counts from the wheel event to the paint after the scroll
  // event it causes, because Studio re-renders the grid on scroll. It counts
  // from the last wheel event before the scroll, so a wheel event that
  // scrolled nothing (at the end of the grid, say) isn't counted into the
  // next step.
  let wheelStart: number | null = null;
  window.addEventListener(
    "wheel",
    (event) => {
      wheelStart = event.timeStamp;
    },
    { capture: true, passive: true },
  );
  window.addEventListener(
    "scroll",
    () => {
      if (wheelStart !== null) {
        record("wheel", wheelStart);
        wheelStart = null;
      }
    },
    { capture: true, passive: true },
  );

  // Watched from page load until each has appeared, then never again, so
  // the probe doesn't query the page while a scenario is measured.
  const pending = new Set<MarkName>(["firstRow", "sidebarTable"]);
  const watchMarks = () => {
    for (const name of pending) {
      if (document.querySelector(selectors[name])) {
        pending.delete(name);
        afterThisFrame(() => {
          state.marks[name] ??= performance.now();
        });
      }
    }

    if (pending.size > 0) {
      requestAnimationFrame(watchMarks);
    }
  };
  requestAnimationFrame(watchMarks);

  // Frames are recorded only while a scenario asks: a frame callback in
  // every window would make Chromium paint frames other scenarios don't.
  // Each recording has its own number, so a stopped one ends at its next
  // callback. Resolves once the first frame has recorded its start.
  let recording = 0;
  const recordFrames = () =>
    new Promise<void>((resolve) => {
      const current = ++recording;
      const tick = (now: number) => {
        if (current === recording) {
          state.frames.push(now);
          resolve();
          requestAnimationFrame(tick);
        }
      };
      requestAnimationFrame(tick);
    });

  window.__studioBench = {
    read: () => state,
    reset(frames) {
      state.frames = [];
      state.interactions = [];
      state.longTasks = [];
      pointerStart = null;
      wheelStart = null;
      recording += 1;
      const startedAt = performance.now();
      return frames ? recordFrames().then(() => startedAt) : startedAt;
    },
    // A frame's duration ends when the next one begins, so to count the
    // whole frame that shows the last input, its rendering included, this
    // stops in the frame after that one is painted, once that frame's tick
    // has recorded its start.
    stopFrames() {
      return new Promise((resolve) => {
        afterNextPaint(() => {
          requestAnimationFrame(() => {
            recording += 1;
            resolve();
          });
        });
      });
    },
    // Timestamps of `count` + 1 consecutive frames.
    idleFrames(count, timeoutMs) {
      return new Promise((resolve, reject) => {
        const deadline = performance.now() + timeoutMs;
        const times: number[] = [];
        const tick = (now: number) => {
          times.push(now);
          if (times.length > count) {
            resolve(times);
          } else if (performance.now() > deadline) {
            reject(new Error("The page painted too few frames in time"));
          } else {
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
      });
    },
    // Resolves with the frame that started the quiet run: the first frame
    // painted after the last gap of 50 ms or more (null on timeout).
    waitForQuiet(quietFrames, timeoutMs) {
      return new Promise((resolve) => {
        const deadline = performance.now() + timeoutMs;
        let last = performance.now();
        let quiet = 0;
        let quietSince: number | null = null;
        const tick = (now: number) => {
          // A frame's timestamp is when the frame began, which can be before
          // the task that delayed it ended: mark the quiet run by the time
          // the callback ran instead.
          if (now - last < 50) {
            quiet += 1;
          } else {
            quiet = 0;
            quietSince = performance.now();
          }
          quietSince ??= performance.now();
          last = now;

          if (quiet >= quietFrames) {
            resolve(quietSince);
          } else if (now > deadline) {
            resolve(null);
          } else {
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
      });
    },
    waitForSelector(selector, timeoutMs) {
      return new Promise((resolve, reject) => {
        const deadline = performance.now() + timeoutMs;
        // Already there when the wait starts: its first paint is unknown,
        // so this resolves after the next one.
        const tick = (inFrame: boolean) => {
          if (document.querySelector(selector)) {
            (inFrame ? afterThisFrame : afterNextPaint)(() =>
              resolve(performance.now()),
            );
          } else if (performance.now() > deadline) {
            reject(new Error(`"${selector}" did not appear in time`));
          } else {
            requestAnimationFrame(() => tick(true));
          }
        };
        tick(false);
      });
    },
    waitForTextChange(selector, previous, timeoutMs) {
      return new Promise((resolve, reject) => {
        const deadline = performance.now() + timeoutMs;
        const tick = () => {
          const text = document.querySelector(selector)?.textContent ?? null;

          if (text !== null && text !== previous) {
            afterThisFrame(() => resolve(performance.now()));
          } else if (performance.now() > deadline) {
            reject(new Error(`"${selector}" did not change in time`));
          } else {
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
      });
    },
  };
}

export class Probe {
  readonly page: Page;
  private readonly cdp: CDPSession;
  private baseline: CdpMetrics = emptyMetrics();
  private startedAt = 0;
  private inFlight = new Map<string, boolean>();
  private dataRequests = 0;
  private dataBytes = 0;
  private otherBytes = 0;

  private constructor(page: Page, cdp: CDPSession) {
    this.page = page;
    this.cdp = cdp;
  }

  /** Attach before the first navigation, so the in-page part runs first. */
  static async attach(page: Page, selectors: ProbeSelectors): Promise<Probe> {
    await page.addInitScript(installInPageProbe, selectors);
    const cdp = await page.context().newCDPSession(page);
    const probe = new Probe(page, cdp);

    await cdp.send("Performance.enable");
    await cdp.send("Network.enable");
    cdp.on("Network.requestWillBeSent", (event) => {
      probe.inFlight.set(
        event.requestId,
        event.type === "Fetch" || event.type === "XHR",
      );
    });
    cdp.on("Network.loadingFinished", (event) => {
      const isData = probe.inFlight.get(event.requestId);

      if (isData === undefined) {
        return;
      }

      probe.inFlight.delete(event.requestId);

      if (isData) {
        probe.dataRequests += 1;
        probe.dataBytes += event.encodedDataLength;
      } else {
        probe.otherBytes += event.encodedDataLength;
      }
    });
    // A request that failed or that the page cancelled was still sent, so a
    // check for no data requests has to see it. It adds no bytes: this event
    // doesn't say how many arrived.
    cdp.on("Network.loadingFailed", (event) => {
      if (probe.inFlight.get(event.requestId)) {
        probe.dataRequests += 1;
      }

      probe.inFlight.delete(event.requestId);
    });

    return probe;
  }

  /** Starts a window for a navigation: everything since navigation start. */
  async beginNavigation(): Promise<void> {
    this.baseline = await this.readCdpMetrics();
    this.startedAt = 0;
    this.resetNetwork();
  }

  /**
   * Starts a window now, on an already loaded page. With `frames`, the
   * window also records every frame until `stopFrames()`, and this returns
   * once the first frame has recorded its start, so input sent after it
   * starts in a recorded frame.
   */
  async begin(
    options: { frames?: boolean; timeoutMs?: number } = {},
  ): Promise<void> {
    const { frames = false, timeoutMs = 10_000 } = options;
    const reset = this.page.evaluate(
      (record) => window.__studioBench!.reset(record),
      frames,
    );

    this.startedAt = frames
      ? await withDeadline(reset, timeoutMs, () => {
          throw new Error("The page did not paint a frame in time");
        })
      : await reset;
    this.baseline = await this.readCdpMetrics();
    this.resetNetwork();
  }

  /**
   * Waits until the page has painted `quietFrames` frames in a row without a
   * gap of 50 ms or more, and no data request is in flight. Returns the page
   * time of the first frame painted after the page's last busy stretch.
   */
  async settle(
    options: { quietFrames?: number; timeoutMs?: number } = {},
  ): Promise<number> {
    const { quietFrames = 10, timeoutMs = 30_000 } = options;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const remaining = Math.max(0, deadline - Date.now());
      const quietSince = await withDeadline(
        this.page.evaluate(
          ([frames, timeout]) =>
            window.__studioBench!.waitForQuiet(frames, timeout),
          [quietFrames, remaining] as const,
        ),
        remaining,
        () => null,
      );

      if (quietSince === null) {
        break;
      }

      if (![...this.inFlight.values()].some(Boolean)) {
        return quietSince;
      }

      await this.page.waitForTimeout(25);
    }

    throw new Error(`Page did not settle within ${timeoutMs} ms`);
  }

  /**
   * Stops recording frames after the next frame painted, counting that
   * frame's whole duration. Call it as soon as the input has taken effect,
   * so the frames that follow, while the page settles, don't dilute the
   * window.
   */
  async stopFrames(timeoutMs = 10_000): Promise<void> {
    await withDeadline(
      this.page.evaluate(() => window.__studioBench!.stopFrames()),
      timeoutMs,
      () => {
        throw new Error("The page did not paint a frame in time");
      },
    );
  }

  /**
   * The display's refresh interval in ms, from `frames` frames of the page
   * while nothing happens in it: Chromium paints at the display's rate, also
   * headless (72 Hz on a 72 Hz display, for example).
   */
  async measureRefreshInterval(
    frames = 40,
    timeoutMs = 10_000,
  ): Promise<number> {
    const timestamps = await withDeadline(
      this.page.evaluate(
        ([count, timeout]) => window.__studioBench!.idleFrames(count, timeout),
        [frames, timeoutMs] as const,
      ),
      timeoutMs,
      () => {
        throw new Error("The page painted too few frames");
      },
    ).catch((error: unknown) => {
      throw new Error(
        `Could not measure the refresh interval: ${error instanceof Error ? error.message : String(error)}`,
      );
    });

    return refreshIntervalFromFrames(timestamps);
  }

  /** Page time at which `selector` first matched, after that frame painted. */
  async waitForSelector(selector: string, timeoutMs = 60_000): Promise<number> {
    return await withDeadline(
      this.page.evaluate(
        ([target, timeout]) =>
          window.__studioBench!.waitForSelector(target, timeout),
        [selector, timeoutMs] as const,
      ),
      timeoutMs,
      () => {
        throw new Error(`"${selector}" did not appear in time`);
      },
    );
  }

  /** Page time at which `selector`'s text changed and the change was painted. */
  async waitForTextChange(
    selector: string,
    previous: string,
    timeoutMs = 30_000,
  ): Promise<number> {
    return await withDeadline(
      this.page.evaluate(
        ([target, before, timeout]) =>
          window.__studioBench!.waitForTextChange(target, before, timeout),
        [selector, previous, timeoutMs] as const,
      ),
      timeoutMs,
      () => {
        throw new Error(`"${selector}" did not change in time`);
      },
    );
  }

  async end(): Promise<WindowResult> {
    const [state, now, domNodes] = await this.page.evaluate(
      () =>
        [
          window.__studioBench!.read(),
          performance.now(),
          document.getElementsByTagName("*").length,
        ] as const,
    );
    if (!state.longTasksObserved) {
      throw new Error(
        "This browser does not report long tasks (Long Tasks API), so max-long-task and tbt can't be measured",
      );
    }

    const metrics = await this.readCdpMetrics();
    const delta = (key: keyof CdpMetrics) =>
      Math.max(0, (metrics[key] - this.baseline[key]) * 1000);
    const longTasksMs = state.longTasks
      .filter((task) => task.startTime >= this.startedAt)
      .map((task) => task.duration);

    return {
      dataBytes: this.dataBytes,
      dataRequests: this.dataRequests,
      domNodes,
      durationMs: now - this.startedAt,
      frameDurationsMs: state.frames
        .slice(1)
        .map((time, index) => time - state.frames[index]!),
      interactions: state.interactions,
      layoutMs: delta("LayoutDuration"),
      longTasksMs,
      mainThreadMs: delta("TaskDuration"),
      marks: state.marks,
      maxLongTaskMs: longTasksMs.length > 0 ? Math.max(...longTasksMs) : 0,
      otherBytes: this.otherBytes,
      scriptMs: delta("ScriptDuration"),
      startedAt: this.startedAt,
      styleMs: delta("RecalcStyleDuration"),
      totalBlockingTimeMs: blockingTimeMs(longTasksMs),
    };
  }

  async detach(): Promise<void> {
    await this.cdp.detach().catch(() => undefined);
  }

  private resetNetwork(): void {
    this.dataRequests = 0;
    this.dataBytes = 0;
    this.otherBytes = 0;
  }

  private async readCdpMetrics(): Promise<CdpMetrics> {
    const { metrics } = await this.cdp.send("Performance.getMetrics");
    const result = emptyMetrics();

    for (const metric of metrics) {
      if (metric.name in result) {
        result[metric.name as keyof CdpMetrics] = metric.value;
      }
    }

    return result;
  }
}

/**
 * Time the page gets beyond a wait's own deadline before the wait is given
 * up from outside: the in-page deadline only runs while frames are painted.
 */
const DEADLINE_MARGIN_MS = 2_000;

const TIMED_OUT = Symbol("timed out");

async function withDeadline<T>(
  wait: Promise<T>,
  timeoutMs: number,
  onTimeout: () => T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The page may still settle the wait later, for example when its context
  // closes. Nothing listens then.
  wait.catch(() => undefined);

  try {
    const outcome = await Promise.race([
      wait,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(
          () => resolve(TIMED_OUT),
          timeoutMs + DEADLINE_MARGIN_MS,
        );
      }),
    ]);

    return outcome === TIMED_OUT ? onTimeout() : outcome;
  } finally {
    clearTimeout(timer);
  }
}

function emptyMetrics(): CdpMetrics {
  return {
    LayoutDuration: 0,
    RecalcStyleDuration: 0,
    ScriptDuration: 0,
    TaskDuration: 0,
  };
}
