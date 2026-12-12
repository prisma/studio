import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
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

const messageFor = (text: string, kind: "date" | "timestamp" | "timestamptz") =>
  expectBlocked(readTypedTemporal(text, kind)).message;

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
  it("accepts ISO dates", () => {
    expect(readTypedTemporal("2026-03-04", "date").status).toBe("valid");
    expect(readTypedTemporal("  2026-3-4 ", "date").status).toBe("valid");
  });

  it("accepts 29 February in a leap year only", () => {
    expect(readTypedTemporal("2028-02-29", "date").status).toBe("valid");
    expect(readTypedTemporal("2000-02-29", "date").status).toBe("valid");
    expect(messageFor("2026-02-29", "date")).toBe("February 2026 has 28 days.");
    expect(messageFor("1900-02-29", "date")).toBe("February 1900 has 28 days.");
  });

  it("blocks impossible dates instead of rolling them over", () => {
    expect(messageFor("2026-02-30", "date")).toBe("February 2026 has 28 days.");
    expect(messageFor("2026-04-31", "date")).toBe("April has 30 days.");
    expect(messageFor("2026-13-01", "date")).toBe("There is no month 13.");
    expect(messageFor("2026-00-10", "date")).toBe("There is no month 0.");
    expect(messageFor("2026-03-00", "date")).toBe("There is no day 0.");
    expect(messageFor("0000-01-01", "date")).toBe("There is no year 0.");
  });

  it("never guesses whether day or month comes first", () => {
    for (const text of ["04/03/2026", "4.3.2026", "04-03-2026"]) {
      expect(expectBlocked(readTypedTemporal(text, "date"))).toEqual({
        message: "Day or month? 2026-03-04 or 2026-04-03",
        status: "blocked",
        suggestions: ["2026-03-04", "2026-04-03"],
      });
    }
  });

  it("still asks for ISO when only one reading is possible", () => {
    expect(messageFor("13/03/2026", "date")).toBe("Use 2026-03-13.");
    expect(messageFor("2026/03/04", "date")).toBe("Use 2026-03-04.");
    expect(messageFor("04/04/2026", "date")).toBe("Use 2026-04-04.");
  });

  it("asks for the format for text it can't read, including two-digit years", () => {
    for (const text of ["sdf", "March 4 2026", "04/03/26"]) {
      expect(messageFor(text, "date")).toBe("Use the format YYYY-MM-DD.");
    }
  });

  it("blocks a time in a date column instead of letting it be dropped", () => {
    expect(messageFor("2026-03-04 10:00", "date")).toBe(
      "No time in this column. Use 2026-03-04.",
    );
  });

  it("accepts infinity, -infinity, BC dates and years beyond JavaScript's range", () => {
    expect(expectValid(readTypedTemporal("infinity", "date")).key).toBe(
      "infinity",
    );
    expect(expectValid(readTypedTemporal("-INFINITY", "timestamp")).key).toBe(
      "-infinity",
    );
    expect(readTypedTemporal("2000-01-01 BC", "date").status).toBe("valid");
    // 1 BC is a leap year in the calendar Postgres uses.
    expect(readTypedTemporal("0001-02-29 BC", "date").status).toBe("valid");
    expect(readTypedTemporal("300000-01-01", "date").status).toBe("valid");
  });

  it("gives the same key to the same date however it was typed", () => {
    expect(expectValid(readTypedTemporal("2026-3-4", "date")).key).toBe(
      expectValid(readTypedTemporal("2026-03-04", "date")).key,
    );
  });
});

describe("readTypedTemporal: timestamps without a timezone", () => {
  it("accepts ISO timestamps with a space or T, seconds and fractions", () => {
    for (const text of [
      "2026-07-15 10:00",
      "2026-07-15T10:00:30",
      "2026-07-15 10:00:30.123456",
      "2026-07-15 24:00:00",
    ]) {
      expect(readTypedTemporal(text, "timestamp").status).toBe("valid");
    }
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
      message: "No timezone in this column. Remove +02:00.",
      status: "blocked",
      suggestions: ["2026-07-15 10:00"],
    });
  });

  it("blocks impossible times", () => {
    expect(messageFor("2026-07-15 25:00", "timestamp")).toBe(
      "Hours go up to 23.",
    );
    expect(messageFor("2026-07-15 10:60", "timestamp")).toBe(
      "Minutes go up to 59.",
    );
    expect(messageFor("2026-07-15 10:00:60", "timestamp")).toBe(
      "Seconds go up to 59.",
    );
    expect(messageFor("2026-07-15 10:00:00.1234567", "timestamp")).toBe(
      "Use at most 6 decimals.",
    );
  });

  it("keeps a typed time in the suggestions for a day/month date", () => {
    expect(
      expectBlocked(readTypedTemporal("04/03/2026 10:00", "timestamp")),
    ).toEqual({
      message: "Day or month? 2026-03-04 or 2026-04-03",
      status: "blocked",
      suggestions: ["2026-03-04 10:00", "2026-04-03 10:00"],
    });
  });

  it("asks for the format for text it can't read", () => {
    expect(messageFor("2026-03-04 10", "timestamp")).toBe(
      "Use the format YYYY-MM-DD HH:MM.",
    );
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

  it("accepts a moment with an offset or Z", () => {
    for (const text of [
      "2026-07-15 10:00+02:00",
      "2026-07-15 10:00+0200",
      "2026-07-15 10:00+02",
      "2026-07-15T10:00:00.000Z",
      "2026-07-15 10:00-03:30",
    ]) {
      expect(readTypedTemporal(text, "timestamptz").status).toBe("valid");
    }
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

  it("asks for an offset, offering the viewer's offset on that date and Z", () => {
    expect(
      expectBlocked(readTypedTemporal("2026-07-15 10:00", "timestamptz")),
    ).toEqual({
      message: "Add a timezone, e.g. +02:00 or Z.",
      status: "blocked",
      suggestions: ["2026-07-15 10:00+02:00", "2026-07-15 10:00Z"],
    });
    // Winter time in Berlin is an hour less.
    expect(messageFor("2026-01-15 10:00", "timestamptz")).toBe(
      "Add a timezone, e.g. +01:00 or Z.",
    );
  });

  it("says when a local time is skipped because the clocks go forward", () => {
    expect(messageFor("2026-03-29 02:30", "timestamptz")).toBe(
      "02:30 is skipped here. Add a timezone.",
    );
  });

  it("offers both offsets when a local time happens twice because the clocks go back", () => {
    expect(
      expectBlocked(readTypedTemporal("2026-10-25 02:30", "timestamptz")),
    ).toEqual({
      message: "02:30 happens twice: +02:00 or +01:00?",
      status: "blocked",
      suggestions: ["2026-10-25 02:30+02:00", "2026-10-25 02:30+01:00"],
    });
  });

  it("blocks offsets Postgres can't store", () => {
    expect(messageFor("2026-07-15 10:00+16:00", "timestamptz")).toBe(
      "Offsets go up to ±15:59.",
    );
  });

  it("asks for Z alone when the viewer is on UTC", () => {
    process.env.TZ = "UTC";

    expect(messageFor("2026-07-15 10:00", "timestamptz")).toBe(
      "Add a timezone, e.g. Z.",
    );
  });

  it("asks for the format for zone names and other text it can't read", () => {
    for (const text of [
      "2026-03-04 10:00 UTC",
      "2026-03-04 10:00 Europe/Berlin",
      "2026-03-04 10",
    ]) {
      const reading = expectBlocked(readTypedTemporal(text, "timestamptz"));

      expect(reading.message).toBe("Use the format YYYY-MM-DD HH:MM+HH:MM.");
      expect(reading.suggestions).not.toContain(text);
    }
  });
});

describe("readTypedTemporal: CodeRabbit review findings", () => {
  const originalTimezone = process.env.TZ;

  afterEach(() => {
    process.env.TZ = originalTimezone;
  });

  it("refuses a draft of only spaces instead of treating it as empty", () => {
    expect(messageFor("   ", "date")).toBe("Use the format YYYY-MM-DD.");
    expect(readTypedTemporal("", "date").status).toBe("empty");
  });

  it("rejects a long invalid suffix quickly", () => {
    const text = `2026-03-04 10:00${" ".repeat(20_000)}x`;
    const started = performance.now();

    expect(readTypedTemporal(text, "timestamptz").status).toBe("blocked");
    expect(performance.now() - started).toBeLessThan(100);
    // Spaces before an offset and before BC still work.
    expect(
      readTypedTemporal("2026-03-04 10:00 +02:00", "timestamptz").status,
    ).toBe("valid");
    expect(readTypedTemporal("2000-01-01 10:00 BC", "timestamp").status).toBe(
      "valid",
    );
  });

  it("compares 24:00:00 as midnight on the following day", () => {
    expect(
      expectValid(readTypedTemporal("2026-03-04 24:00:00", "timestamp")).key,
    ).toBe(
      expectValid(readTypedTemporal("2026-03-05T00:00:00.000Z", "timestamp"))
        .key,
    );
    expect(
      expectValid(readTypedTemporal("2026-03-04 24:00Z", "timestamptz")).key,
    ).toBe(
      expectValid(readTypedTemporal("2026-03-05 00:00Z", "timestamptz")).key,
    );
    expect(messageFor("2026-03-04 24:00:01", "timestamp")).toBe(
      "Hours go up to 23.",
    );
  });

  it("asks a date-only timestamptz draft for the full format, not just an offset", () => {
    process.env.TZ = "Europe/Berlin";

    expect(messageFor("2026-03-04", "timestamptz")).toBe(
      "Use the format YYYY-MM-DD HH:MM+HH:MM.",
    );
  });

  it("refuses years outside Postgres's range and keeps the ones it can store", () => {
    expect(messageFor("9999999-01-01", "date")).toBe("Years go up to 5874897.");
    expect(messageFor("300000-01-01 10:00", "timestamp")).toBe(
      "Years go up to 294276.",
    );
    expect(readTypedTemporal("300000-01-01", "date").status).toBe("valid");
    expect(readTypedTemporal("4713-01-01 BC", "date").status).toBe("valid");
  });

  it("keeps distinct timestamptz values beyond JavaScript's range distinct", () => {
    const first = expectValid(
      readTypedTemporal("280000-01-01 00:00+00", "timestamptz"),
    );
    const second = expectValid(
      readTypedTemporal("280000-01-02 00:00+00", "timestamptz"),
    );

    expect(first.key).not.toBe(second.key);
    expect(first.key).toBe("280000-01-01 00:00:00.000000Z");
    expect(first.calendarDate).toBeNull();
    expect(
      expectValid(readTypedTemporal("0001-01-01 01:00+02:00", "timestamptz"))
        .key,
    ).toBe("0001-12-31 BC 23:00:00.000000Z");
  });

  it("offers only Z when the viewer's historic offset has seconds", () => {
    process.env.TZ = "Europe/Paris";

    // Paris used local mean time (+00:09:21) in 1900.
    expect(
      expectBlocked(readTypedTemporal("1900-01-01 10:00", "timestamptz")),
    ).toEqual({
      message: "Add a timezone, e.g. Z.",
      status: "blocked",
      suggestions: ["1900-01-01 10:00Z"],
    });
  });
});

describe("readTypedTemporal: Postgres range boundaries", () => {
  it("goes back to 24 November 4714 BC, Postgres's first day", () => {
    expect(readTypedTemporal("4714-11-24 BC", "date").status).toBe("valid");
    expect(readTypedTemporal("4714-11-24 00:00 BC", "timestamp").status).toBe(
      "valid",
    );
    expect(messageFor("4714-11-23 BC", "date")).toBe(
      "Dates go back to 4714-11-24 BC.",
    );
    expect(messageFor("4715-01-01 BC", "date")).toBe(
      "Dates go back to 4714-11-24 BC.",
    );
  });

  it("checks the upper limit after 24:00 and offsets move the value", () => {
    expect(readTypedTemporal("294276-12-31 23:59:59", "timestamp").status).toBe(
      "valid",
    );
    expect(messageFor("294276-12-31 24:00", "timestamp")).toBe(
      "Years go up to 294276.",
    );
    // 23:00 at UTC-02:00 is 01:00 UTC on 1 January 294277.
    expect(messageFor("294276-12-31 23:00-02:00", "timestamptz")).toBe(
      "Years go up to 294276.",
    );
    expect(readTypedTemporal("5874897-12-31", "date").status).toBe("valid");
  });

  it("can check a value against another column kind's range", () => {
    expect(
      readTypedTemporal("300000-01-01", "date", { rangeKind: "timestamp" })
        .status,
    ).toBe("blocked");
    expect(readTypedTemporal("300000-01-01", "date").status).toBe("valid");
  });
});

describe("readTypedTemporal: CodeRabbit's range examples", () => {
  it("keeps 4714 BC dates after 24 November editable", () => {
    expect(readTypedTemporal("4714-12-01 BC", "date").status).toBe("valid");
    expect(messageFor("4714-01-01 BC", "date")).toBe(
      "Dates go back to 4714-11-24 BC.",
    );
  });

  it("checks a timestamptz's year after its offset is applied", () => {
    // 294277-01-01 00:00 at +15:00 is 294276-12-31 09:00 UTC.
    expect(
      readTypedTemporal("294277-01-01 00:00+15:00", "timestamptz").status,
    ).toBe("valid");
    // 294276-12-31 23:00 at -01:00 is 294277-01-01 00:00 UTC.
    expect(messageFor("294276-12-31 23:00-01:00", "timestamptz")).toBe(
      "Years go up to 294276.",
    );
  });
});

describe("readTypedTemporal: extremely long years", () => {
  it("refuses years too long to count instead of letting NaN pass the range check", () => {
    const nines = "9".repeat(309);

    expect(messageFor(`${nines}-01-01 10:00`, "timestamp")).toBe(
      "Years go up to 294276.",
    );
    expect(messageFor(`${nines}-01-01 10:00Z`, "timestamptz")).toBe(
      "Years go up to 294276.",
    );
    expect(messageFor(`${"9".repeat(20)}-01-01`, "date")).toBe(
      "Years go up to 5874897.",
    );
    expect(messageFor(`${"9".repeat(20)}-01-01 BC`, "date")).toBe(
      "Dates go back to 4714-11-24 BC.",
    );
    // Values an offset moves back into range are still accepted.
    expect(
      readTypedTemporal("294277-01-01 00:00+15:00", "timestamptz").status,
    ).toBe("valid");
  });
});
