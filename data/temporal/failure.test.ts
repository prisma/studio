import { describe, expect, it } from "vitest";

import {
  describeRetryState,
  failureOrigin,
  parseStackTrace,
  shortenPath,
} from "./failure";

const typeScriptStack = `ApplicationFailure: CardExpired: payment method card_expired_0005 expired
    at create (/mnt/app/code/bundle/node_modules/@temporalio/common/lib/failure.js:183:16)
    at chargeSubscription (/mnt/app/code/bundle/apps/shop/activities.ts:171:32)
    at async execute (/mnt/app/code/bundle/node_modules/@temporalio/worker/lib/activity.js:95:28)`;

describe("parseStackTrace", () => {
  it("reads the frames of a TypeScript stack and leaves the message line out", () => {
    const frames = parseStackTrace(typeScriptStack);

    expect(
      frames.map((frame) => [frame.functionName, frame.line, frame.isLibrary]),
    ).toEqual([
      ["create", 183, true],
      ["chargeSubscription", 171, false],
      ["execute", 95, true],
    ]);
    expect(frames[1]).toMatchObject({
      column: 32,
      file: "/mnt/app/code/bundle/apps/shop/activities.ts",
    });
  });

  it("reads Python, Java and Go frames", () => {
    expect(
      parseStackTrace(
        '  File "/app/activities.py", line 42, in charge_subscription',
      )[0],
    ).toMatchObject({
      file: "/app/activities.py",
      functionName: "charge_subscription",
      isLibrary: false,
      line: 42,
    });
    expect(
      parseStackTrace(
        "at com.shop.Billing.charge(Billing.java:57)\nat io.temporal.internal.Worker.run(Worker.java:9)",
      ).map((frame) => [frame.functionName, frame.line, frame.isLibrary]),
    ).toEqual([
      ["com.shop.Billing.charge", 57, false],
      ["io.temporal.internal.Worker.run", 9, true],
    ]);
    expect(
      parseStackTrace(
        "shop/billing.ChargeSubscription(0xc000, 0x1)\n\t/src/shop/billing/charge.go:88 +0x1a5",
      )[0],
    ).toMatchObject({
      file: "/src/shop/billing/charge.go",
      functionName: "shop/billing.ChargeSubscription",
      line: 88,
    });
    expect(
      parseStackTrace(
        "shop.(*Billing).Charge(0xc000)\n\t/src/shop/billing/charge.go:92 +0x2b",
      )[0],
    ).toMatchObject({
      file: "/src/shop/billing/charge.go",
      functionName: "shop.(*Billing).Charge",
      isLibrary: false,
      line: 92,
    });
  });

  it("parses prefix-free and module-qualified Java frames emitted by the Temporal Java SDK", () => {
    const frames = parseStackTrace(
      [
        "com.shop.Billing.charge(Billing.java:57)",
        "java.base/java.lang.Thread.run(Thread.java:833)",
        "io.temporal.internal.Worker.run(Worker.java:9)",
        "app//com.shop.Billing$Inner.run(Billing.java:99)",
      ].join("\n"),
    );

    expect(
      frames.map((frame) => [
        frame.functionName,
        frame.file,
        frame.line,
        frame.isLibrary,
      ]),
    ).toEqual([
      ["com.shop.Billing.charge", "Billing.java", 57, false],
      ["java.base/java.lang.Thread.run", "Thread.java", 833, true],
      ["io.temporal.internal.Worker.run", "Worker.java", 9, true],
      ["app//com.shop.Billing$Inner.run", "Billing.java", 99, false],
    ]);
  });

  it("returns no frames for a failure without a stack", () => {
    expect(parseStackTrace(undefined)).toEqual([]);
    expect(parseStackTrace("just a message")).toEqual([]);
  });

  it("parses JavaScript paths containing spaces and does not misclassify 'native' substrings", () => {
    const frames = parseStackTrace(
      `Error: boom
    at nativeCheckout (C:\\Work Projects\\orders.ts:12:3)
    at /Users/My App/billing.ts:44:9
    at Array.map (native:1:1)`,
    );

    expect(frames).toEqual([
      expect.objectContaining({
        column: 3,
        file: "C:\\Work Projects\\orders.ts",
        functionName: "nativeCheckout",
        isLibrary: false,
        line: 12,
      }),
      expect.objectContaining({
        column: 9,
        file: "/Users/My App/billing.ts",
        isLibrary: false,
        line: 44,
      }),
      expect.objectContaining({
        file: "native",
        functionName: "Array.map",
        isLibrary: true,
        line: 1,
      }),
    ]);
  });
  it("normalizes Windows separators, keeps anonymous app frames, and does not misclassify an unqualified temporalio directory", () => {
    const frames = parseStackTrace(
      `Error: boom
    at invoke (C:\\app\\node_modules\\dependency\\index.js:10:2)
    at Object.<anonymous> (/app/activities.js:12:3)
    at charge (/app/temporalio/orders.ts:12:3)
    at run (C:\\venv\\Lib\\site-packages\\temporalio\\worker.py:42:1)`,
    );

    expect(
      frames.map((frame) => [frame.functionName, frame.isLibrary]),
    ).toEqual([
      ["invoke", true],
      ["Object.<anonymous>", false],
      ["charge", false],
      ["run", true],
    ]);
  });
  it("applies runtime symbol prefixes only to the stack format they identify", () => {
    const jsFrames = parseStackTrace(
      `Error: payment failed
    at java.charge (/app/orders.ts:12:3)`,
    );

    expect(jsFrames).toEqual([
      expect.objectContaining({
        column: 3,
        file: "/app/orders.ts",
        functionName: "java.charge",
        isLibrary: false,
        line: 12,
      }),
    ]);

    expect(
      failureOrigin({
        message: "payment failed",
        stackTrace: `Error: payment failed
    at java.charge (/app/orders.ts:12:3)`,
      }),
    ).toMatchObject({
      file: "/app/orders.ts",
      functionName: "java.charge",
      isLibrary: false,
      line: 12,
    });

    const javaFrames = parseStackTrace(
      "java.lang.Thread.run(Thread.java:833)\ncom.shop.Orders.charge(Orders.java:12)",
    );
    expect(
      javaFrames.map((frame) => [frame.functionName, frame.isLibrary]),
    ).toEqual([
      ["java.lang.Thread.run", true],
      ["com.shop.Orders.charge", false],
    ]);

    const goFrames = parseStackTrace(
      "go.temporal.io/sdk/internal.(*worker).run(0xc000)\n\t/src/worker.go:10 +0x1a",
    );
    expect(goFrames[0]).toMatchObject({
      functionName: "go.temporal.io/sdk/internal.(*worker).run",
      isLibrary: true,
    });
  });
});

describe("failureOrigin", () => {
  it("names the first frame in the user's own code, from the cause that holds the reason", () => {
    expect(
      failureOrigin({
        cause: { message: "expired", stackTrace: typeScriptStack },
        message: "Activity task failed",
        stackTrace: `Error: Activity task failed
    at outerWorkflow (/mnt/app/code/bundle/apps/shop/workflows.ts:44:12)`,
      }),
    ).toMatchObject({ functionName: "chargeSubscription", line: 171 });
  });

  it("checks intermediate causes from deepest to outermost when the root cause has no user frame", () => {
    expect(
      failureOrigin({
        cause: {
          cause: { message: "socket closed" },
          message: "gateway error",
          stackTrace: `Error: gateway error
    at charge (/app/orders.ts:12:3)`,
        },
        message: "Activity task failed",
      }),
    ).toMatchObject({
      file: "/app/orders.ts",
      functionName: "charge",
      line: 12,
    });
  });

  it("selects the throwing (innermost) user frame from Python tracebacks", () => {
    const pythonStack = [
      "Traceback (most recent call last):",
      '  File "/usr/lib/python3.11/site-packages/temporalio/worker/_activity.py", line 100, in execute',
      '  File "/app/workflow.py", line 10, in invoke',
      '  File "/app/activities.py", line 42, in charge',
      "ValueError: declined",
    ].join("\n");

    expect(
      failureOrigin({
        message: "declined",
        stackTrace: pythonStack,
      }),
    ).toMatchObject({
      file: "/app/activities.py",
      functionName: "charge",
      line: 42,
    });
  });

  it("skips Windows dependency frames and selects the following user frame", () => {
    expect(
      failureOrigin({
        message: "boom",
        stackTrace: `Error: boom
    at invoke (C:\\app\\node_modules\\dependency\\index.js:10:2)
    at processOrder (C:\\app\\src\\orders.ts:24:5)`,
      }),
    ).toMatchObject({
      file: "C:\\app\\src\\orders.ts",
      functionName: "processOrder",
      line: 24,
    });
  });

  it("keeps anonymous frames that point to application source and user code under /app/temporalio/", () => {
    expect(
      failureOrigin({
        message: "boom",
        stackTrace: `Error: boom
    at Object.<anonymous> (/app/activities.js:12:3)`,
      }),
    ).toMatchObject({
      file: "/app/activities.js",
      functionName: "Object.<anonymous>",
      line: 12,
    });
    expect(
      failureOrigin({
        message: "boom",
        stackTrace: `Error: boom
    at charge (/app/temporalio/orders.ts:12:3)`,
      }),
    ).toMatchObject({
      file: "/app/temporalio/orders.ts",
      functionName: "charge",
      line: 12,
    });
  });

  it("skips the SDK's failure factory in a bundle, where no path marks it as library code", () => {
    expect(
      failureOrigin({
        message: "No reviewer decided within 30 minutes",
        stackTrace: `ApplicationFailure: No reviewer decided within 30 minutes
    at nonRetryable (/app/workflow-bundle-7c39.js:1969:24)
    at orderFulfillment (/app/workflow-bundle-7c39.js:9819:104)`,
      }),
    ).toMatchObject({ functionName: "orderFulfillment", line: 9819 });
  });

  it("stops skipping after the SDK factory frame so a user function named create is preserved", () => {
    expect(
      failureOrigin({
        message: "bad order",
        stackTrace: `ApplicationFailure: bad order
    at nonRetryable (/app/workflow-bundle-7c39.js:1969:24)
    at create (/app/workflow-bundle-7c39.js:9819:104)
    at orderFulfillment (/app/workflow-bundle-7c39.js:9900:12)`,
      }),
    ).toMatchObject({ functionName: "create", line: 9819 });
    expect(
      failureOrigin({
        message: "bad order",
        stackTrace: `ApplicationFailure: bad order
    at ApplicationFailure.create (/app/workflow-bundle-7c39.js:1900:12)
    at ApplicationFailure.nonRetryable (/app/workflow-bundle-7c39.js:1969:24)
    at create (/app/workflow-bundle-7c39.js:9819:104)`,
      }),
    ).toMatchObject({ functionName: "create", line: 9819 });
  });

  it("keeps a function of the user's own that has a factory's name", () => {
    expect(
      failureOrigin({
        message: "boom",
        stackTrace: `Error: boom
    at create (/app/apps/shop/orders.ts:12:3)`,
      }),
    ).toMatchObject({ functionName: "create", line: 12 });
  });

  it("names nothing when every frame is library code", () => {
    expect(
      failureOrigin({
        message: "timeout",
        stackTrace:
          "at run (/app/node_modules/@temporalio/worker/lib/worker.js:1:2)",
      }),
    ).toBeNull();
  });
});

describe("shortenPath", () => {
  it("keeps the last parts of a path on POSIX and Windows", () => {
    expect(shortenPath("/mnt/app/code/bundle/apps/shop/activities.ts")).toBe(
      "apps/shop/activities.ts",
    );
    expect(shortenPath("C:\\deploy\\apps\\shop\\orders.ts")).toBe(
      "apps/shop/orders.ts",
    );
    expect(shortenPath("activities.ts")).toBe("activities.ts");
  });
});

describe("describeRetryState", () => {
  it("says why a failed Activity was not retried and ignores unknown or prototype keys", () => {
    expect(describeRetryState("NON_RETRYABLE_FAILURE")).toBe(
      "Not retried: the failure is marked non-retryable.",
    );
    expect(describeRetryState("TIMEOUT")).toBe(
      "Not retried: its timeout expired, or the next retry would exceed it.",
    );
    expect(describeRetryState(undefined)).toBeUndefined();
    expect(describeRetryState("toString")).toBeUndefined();
    expect(describeRetryState("constructor")).toBeUndefined();
    expect(describeRetryState("__proto__")).toBeUndefined();
  });
});
