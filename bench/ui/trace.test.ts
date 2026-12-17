import { describe, expect, it } from "vitest";

import { scriptStartMsFromTrace } from "./trace";

const thread = (pid: number, tid: number, name: string) => ({
  args: { name },
  name: "thread_name",
  ph: "M",
  pid,
  tid,
  ts: 0,
});

const span = (name: string, ts: number, dur: number, pid = 1, tid = 10) => ({
  dur,
  name,
  ph: "X",
  pid,
  tid,
  ts,
});

describe("scriptStartMsFromTrace", () => {
  it("sums script compile and evaluate time on the renderer main thread", () => {
    const trace = {
      traceEvents: [
        thread(1, 10, "CrRendererMain"),
        thread(1, 11, "ThreadPoolForegroundWorker"),
        span("v8.compileModule", 0, 20_000),
        // An evaluation that compiles lazily inside it is counted once.
        span("v8.evaluateModule", 30_000, 100_000),
        span("v8.compile", 40_000, 5_000),
        span("EvaluateScript", 200_000, 10_000),
        // Not script work, or not on the main thread: ignored.
        span("Layout", 300_000, 50_000),
        span("v8.compile", 0, 900_000, 1, 11),
        { name: "v8.compile", ph: "B", pid: 1, tid: 10, ts: 400_000 },
      ],
    };

    expect(scriptStartMsFromTrace(trace)).toBe(130);
  });

  it("uses the renderer main thread that ran the most script", () => {
    const trace = [
      thread(1, 10, "CrRendererMain"),
      thread(2, 20, "CrRendererMain"),
      span("v8.evaluateModule", 0, 5_000, 1, 10),
      span("v8.evaluateModule", 0, 80_000, 2, 20),
    ];

    expect(scriptStartMsFromTrace(trace)).toBe(80);
  });

  it("is 0 when the trace has no script events", () => {
    expect(scriptStartMsFromTrace([thread(1, 10, "CrRendererMain")])).toBe(0);
  });

  it("refuses something that is not a Chrome trace", () => {
    expect(() => scriptStartMsFromTrace({ events: [] })).toThrow(
      "Not a Chrome trace",
    );
  });
});
