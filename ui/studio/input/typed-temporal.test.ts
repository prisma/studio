import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getTypedTemporalExample,
  getTypedTemporalHint,
  getTypedTemporalKind,
  readTypedTemporal,
  type TypedTemporalReading,
} from "./typed-temporal";

function expectValid(reading: TypedTemporalReading) {
  if (reading.status !== "valid") {
    throw new Error(`expected a valid reading, got ${JSON.stringify(reading)}`);
  }

  return reading;
}

function expectBlocked(reading: TypedTemporalReading) {
  if (reading.status !== "blocked") {
    throw new Error(
      `expected a blocked reading, got ${JSON.stringify(reading)}`,
    );
  }

  return reading;
}

describe("getTypedTemporalKind", () => {
  it("tells date, timestamp and timestamptz columns apart by their format", () => {
    expect(getTypedTemporalKind("YYYY-MM-DD")).toBe("date");
    expect(getTypedTemporalKind("YYYY-MM-DD HH:mm:ss.SSS")).toBe("timestamp");
    expect(getTypedTemporalKind("YYYY-MM-DD HH:mm:ss.SSSZZ")).toBe(
      "timestamptz",
    );
  });
});

describe("readTypedTemporal: dates", () => {
  it("describes an ISO date in words", () => {
    expect(expectValid(readTypedTemporal("2026-03-04", "date")).preview).toBe(
      "Wednesday 4 March 2026",
    );
  });

  it("accepts 29 February in a leap year only", () => {
    expect(expectValid(readTypedTemporal("2028-02-29", "date")).preview).toBe(
      "Tuesday 29 February 2028",
    );
    expect(expectBlocked(readTypedTemporal("2026-02-29", "date")).message).toBe(
      "February 2026 has 28 days.",
    );
    expect(expectBlocked(readTypedTemporal("1900-02-29", "date")).message).toBe(
      "February 1900 has 28 days.",
    );
    expect(readTypedTemporal("2000-02-29", "date").status).toBe("valid");
  });

  it("blocks impossible dates instead of rolling them over", () => {
    expect(expectBlocked(readTypedTemporal("2026-02-30", "date")).message).toBe(
      "February 2026 has 28 days.",
    );
    expect(expectBlocked(readTypedTemporal("2026-04-31", "date")).message).toBe(
      "April has 30 days.",
    );
    expect(expectBlocked(readTypedTemporal("2026-13-01", "date")).message).toBe(
      "There is no month 13.",
    );
    expect(expectBlocked(readTypedTemporal("2026-00-10", "date")).message).toBe(
      "There is no month 0.",
    );
    expect(expectBlocked(readTypedTemporal("2026-03-00", "date")).message).toBe(
      "There is no day 0.",
    );
    expect(expectBlocked(readTypedTemporal("0000-01-01", "date")).message).toBe(
      "There is no year 0.",
    );
  });

  it("never guesses whether day or month comes first", () => {
    const reading = expectBlocked(readTypedTemporal("04/03/2026", "date"));

    expect(reading.message).toBe(
      "Day or month first? Write 2026-03-04 for 4 March or 2026-04-03 for 3 April.",
    );
    expect(reading.suggestions).toEqual(["2026-03-04", "2026-04-03"]);

    for (const text of ["4.3.2026", "04-03-2026"]) {
      expect(
        expectBlocked(readTypedTemporal(text, "date")).suggestions,
      ).toEqual(["2026-03-04", "2026-04-03"]);
    }
  });

  it("still asks for ISO when only one reading is possible", () => {
    expect(expectBlocked(readTypedTemporal("13/03/2026", "date"))).toEqual({
      message: "Write it as year-month-day: 2026-03-13.",
      status: "blocked",
      suggestions: ["2026-03-13"],
    });
    expect(
      expectBlocked(readTypedTemporal("2026/03/04", "date")).suggestions,
    ).toEqual(["2026-03-04"]);
    expect(
      expectBlocked(readTypedTemporal("04/04/2026", "date")).suggestions,
    ).toEqual(["2026-04-04"]);
  });

  it("asks for the full year instead of guessing the century", () => {
    expect(expectBlocked(readTypedTemporal("04/03/26", "date")).message).toBe(
      "Write the full year, like 2026-03-04.",
    );
  });

  it("blocks text it can't read", () => {
    expect(
      expectBlocked(readTypedTemporal("March 4 2026", "date")).message,
    ).toBe("Not a date Studio can read. Write it like 2026-03-04.");
  });

  it("blocks a time in a date column instead of letting it be dropped", () => {
    expect(
      expectBlocked(readTypedTemporal("2026-03-04 10:00", "date")),
    ).toEqual({
      message: "This column has no time. Remove it: 2026-03-04.",
      status: "blocked",
      suggestions: ["2026-03-04"],
    });
  });

  it("accepts infinity, -infinity and BC dates", () => {
    expect(expectValid(readTypedTemporal("infinity", "date")).preview).toBe(
      "infinity: later than every other value",
    );
    expect(expectValid(readTypedTemporal("-infinity", "timestamp")).key).toBe(
      "-infinity",
    );
    expect(
      expectValid(readTypedTemporal("2000-01-01 BC", "date")).preview,
    ).toMatch(/^\w+day 1 January 2000 BC$/);
    // 1 BC is a leap year in the calendar Postgres uses.
    expect(readTypedTemporal("0001-02-29 BC", "date").status).toBe("valid");
  });

  it("gives the same key to the same date however it was typed", () => {
    expect(expectValid(readTypedTemporal("2026-3-4", "date")).key).toBe(
      expectValid(readTypedTemporal("2026-03-04", "date")).key,
    );
  });
});

describe("readTypedTemporal: timestamps without a timezone", () => {
  it("describes the wall-clock time as typed", () => {
    expect(
      expectValid(readTypedTemporal("2026-07-15 10:00:00", "timestamp"))
        .preview,
    ).toBe("Wednesday 15 July 2026, 10:00 (no timezone)");
    expect(
      expectValid(readTypedTemporal("2026-07-15T10:00:30.5", "timestamp"))
        .preview,
    ).toBe("Wednesday 15 July 2026, 10:00:30.5 (no timezone)");
  });

  it("reads Studio's own trailing Z as the same wall-clock time", () => {
    expect(
      expectValid(readTypedTemporal("2026-07-15T10:00:00.000Z", "timestamp"))
        .key,
    ).toBe(expectValid(readTypedTemporal("2026-07-15 10:00", "timestamp")).key);
  });

  it("blocks an offset that the column would silently drop", () => {
    expect(
      expectBlocked(readTypedTemporal("2026-07-15 10:00+02:00", "timestamp")),
    ).toEqual({
      message: "This column has no timezone. Remove +02:00: 2026-07-15 10:00.",
      status: "blocked",
      suggestions: ["2026-07-15 10:00"],
    });
  });

  it("blocks impossible times", () => {
    expect(
      expectBlocked(readTypedTemporal("2026-07-15 25:00", "timestamp")).message,
    ).toBe("Hours go up to 23.");
    expect(
      expectBlocked(readTypedTemporal("2026-07-15 10:60", "timestamp")).message,
    ).toBe("Minutes go up to 59.");
    expect(
      expectBlocked(readTypedTemporal("2026-07-15 10:00:60", "timestamp"))
        .message,
    ).toBe("Seconds go up to 59.");
    expect(
      expectBlocked(
        readTypedTemporal("2026-07-15 10:00:00.1234567", "timestamp"),
      ).message,
    ).toBe("Seconds take at most 6 decimal places.");
    expect(readTypedTemporal("2026-07-15 24:00:00", "timestamp").status).toBe(
      "valid",
    );
  });

  it("keeps a time typed after a day/month date in the suggestions", () => {
    expect(
      expectBlocked(readTypedTemporal("04/03/2026 10:00", "timestamp"))
        .suggestions,
    ).toEqual(["2026-03-04 10:00", "2026-04-03 10:00"]);
  });
});

describe("readTypedTemporal: timestamps with a timezone", () => {
  const originalTimezone = process.env.TZ;

  beforeEach(() => {
    process.env.TZ = "Europe/Berlin";
  });

  afterEach(() => {
    process.env.TZ = originalTimezone;
  });

  it("describes a moment with an offset, and when it is in UTC", () => {
    expect(
      expectValid(readTypedTemporal("2026-07-15 10:00+02:00", "timestamptz"))
        .preview,
    ).toBe("Wednesday 15 July 2026, 10:00 at UTC+02:00 (08:00 UTC)");
    expect(
      expectValid(readTypedTemporal("2026-07-15 01:00+02", "timestamptz"))
        .preview,
    ).toBe(
      "Wednesday 15 July 2026, 01:00 at UTC+02:00 (Tuesday 14 July 2026, 23:00 UTC)",
    );
    expect(
      expectValid(readTypedTemporal("2026-07-15T10:00:00.000Z", "timestamptz"))
        .preview,
    ).toBe("Wednesday 15 July 2026, 10:00 UTC");
  });

  it("gives the same key to the same moment written with different offsets", () => {
    expect(
      expectValid(readTypedTemporal("2026-07-15 10:00+0200", "timestamptz"))
        .key,
    ).toBe(
      expectValid(readTypedTemporal("2026-07-15T08:00:00.000Z", "timestamptz"))
        .key,
    );
  });

  it("asks for an offset, offering the viewer's offset on that date and UTC", () => {
    expect(
      expectBlocked(readTypedTemporal("2026-07-15 10:00", "timestamptz")),
    ).toEqual({
      message:
        "Add a timezone: 2026-07-15 10:00+02:00 (yours) or 2026-07-15 10:00Z (UTC).",
      status: "blocked",
      suggestions: ["2026-07-15 10:00+02:00", "2026-07-15 10:00Z"],
    });
    // Winter time in Berlin is an hour less.
    expect(
      expectBlocked(readTypedTemporal("2026-01-15 10:00", "timestamptz"))
        .suggestions,
    ).toEqual(["2026-01-15 10:00+01:00", "2026-01-15 10:00Z"]);
  });

  it("says when a local time doesn't exist because the clocks go forward", () => {
    expect(
      expectBlocked(readTypedTemporal("2026-03-29 02:30", "timestamptz")),
    ).toEqual({
      message:
        "02:30 doesn't exist here on 29 March 2026 (clocks go forward). Try 2026-03-29 02:30Z.",
      status: "blocked",
      suggestions: ["2026-03-29 02:30Z"],
    });
  });

  it("offers both moments when a local time happens twice because the clocks go back", () => {
    expect(
      expectBlocked(readTypedTemporal("2026-10-25 02:30", "timestamptz"))
        .suggestions,
    ).toEqual(["2026-10-25 02:30+02:00", "2026-10-25 02:30+01:00"]);
  });

  it("blocks offsets Postgres can't store", () => {
    expect(
      expectBlocked(readTypedTemporal("2026-07-15 10:00+16:00", "timestamptz"))
        .message,
    ).toBe("Offsets go from -15:59 to +15:59.");
  });

  it("offers a single suggestion when the viewer is on UTC", () => {
    process.env.TZ = "UTC";

    expect(
      expectBlocked(readTypedTemporal("2026-07-15 10:00", "timestamptz")),
    ).toEqual({
      message: "Add a timezone, like 2026-07-15 10:00Z.",
      status: "blocked",
      suggestions: ["2026-07-15 10:00Z"],
    });
  });
});

describe("readTypedTemporal: review follow-ups", () => {
  it("never suggests exactly what was typed", () => {
    for (const text of [
      "2026-03-04 10:00 UTC",
      "2026-03-04 10:00 Europe/Berlin",
      "2026-03-04 10",
    ]) {
      const reading = expectBlocked(readTypedTemporal(text, "timestamptz"));

      expect(reading.suggestions).not.toContain(text);
      expect(reading.message).toBe(
        "Not a date Studio can read. Write it like 2026-03-04 10:00+02:00.",
      );
    }
  });

  it("leaves out the weekday for years beyond what JavaScript can count", () => {
    expect(expectValid(readTypedTemporal("300000-01-01", "date")).preview).toBe(
      "1 January 300000",
    );
  });
});

describe("readTypedTemporal: examples and hints", () => {
  it("uses the cell's stored value as the example in messages", () => {
    expect(
      expectBlocked(
        readTypedTemporal("sdf", "date", {
          example: getTypedTemporalExample("2026-02-03", "date"),
        }),
      ).message,
    ).toBe("Not a date Studio can read. Write it like 2026-02-03.");
    expect(
      getTypedTemporalExample("2026-07-15T10:00:00.000Z", "timestamptz"),
    ).toBe("2026-07-15 10:00Z");
    expect(
      getTypedTemporalExample("2026-07-15T10:00:00.000Z", "timestamp"),
    ).toBe("2026-07-15 10:00");
    expect(getTypedTemporalExample("infinity", "date")).toBeUndefined();
  });

  it("gives a quiet format hint for each kind", () => {
    expect(getTypedTemporalHint("date", "2026-02-03")).toBe(
      "Year-month-day, like 2026-02-03",
    );
    expect(getTypedTemporalHint("timestamptz")).toBe(
      "Year-month-day and a timezone, like 2026-03-04 10:00+02:00",
    );
  });
});
