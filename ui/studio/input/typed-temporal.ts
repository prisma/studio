/**
 * Reads a date or timestamp a person typed into a cell editor, without
 * guessing (PRS-1212).
 *
 * - Only ISO year-month-day input is accepted, plus Postgres's `infinity` and
 *   `-infinity`. Studio never decides whether `04/03/2026` means 4 March or
 *   3 April: it blocks the value and shows both ISO spellings.
 * - Impossible values (30 February, month 13, hour 25) are blocked with a
 *   short reason instead of being rolled over.
 * - A `timestamptz` needs an explicit offset, so the moment never depends on
 *   whose timezone reads it. The suggestions offer the offset the viewer's
 *   own timezone has on that date, and UTC.
 *
 * Valid text is saved exactly as typed. This module only decides whether it
 * may be saved and describes it in words for the preview under the input.
 */

export type TypedTemporalKind = "date" | "timestamp" | "timestamptz";

export type TypedTemporalReading =
  | { status: "empty" }
  | {
      status: "valid";
      /**
       * Identifies the stored value, for change detection: the same date or
       * moment typed two ways has the same key.
       */
      key: string;
      /**
       * The wall-clock parts as typed (`date`/`timestamp`), or the moment
       * (`timestamptz`), for the calendar. `null` for `infinity` and values a
       * JS Date cannot hold.
       */
      calendarDate: Date | null;
    }
  | {
      status: "blocked";
      message: string;
      /** ISO spellings the person may have meant, if Studio can tell. */
      suggestions: string[];
    };

interface DateParts {
  bc: boolean;
  day: number;
  month: number;
  year: number;
}

interface TimeParts {
  fraction: string;
  hour: number;
  minute: number;
  second: number;
  /** Whether seconds were typed at all. */
  hasSeconds: boolean;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** Matched after a trailing " BC" is removed, so no two parts compete for the same spaces. */
const ISO_PATTERN =
  /^(\d{4,})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d+))?)?\s*(Z|[+-]\d{1,2}(?::?\d{2})?)?)?$/i;

const OTHER_NUMERIC_DATE_PATTERN =
  /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})((?:[T ]|\s+).*)?$/i;

/** Postgres keeps at most microseconds. */
const MAX_FRACTION_DIGITS = 6;
/** Postgres accepts offsets up to ±15:59. */
const MAX_OFFSET_HOURS = 15;
/** The latest year Postgres can store in a `date`, and in a timestamp. */
const MAX_DATE_YEAR = 5_874_897;
const MAX_TIMESTAMP_YEAR = 294_276;
/** Postgres's first day, 24 November 4714 BC (astronomical year -4713). */
const FIRST_DAY = { day: 24, month: 11, year: -4713 };
/**
 * Years beyond this can't be stored as any kind, and an offset or 24:00 moves
 * a value by at most a day, so they are refused before any arithmetic (a long
 * enough year would overflow to Infinity and turn into NaN).
 */
const MAX_READABLE_YEAR = 10_000_000;

export function getTypedTemporalKind(format: string): TypedTemporalKind {
  if (format.includes("Z")) {
    return "timestamptz";
  }

  return format.includes(":") ? "timestamp" : "date";
}

const FORMATS: Record<TypedTemporalKind, string> = {
  date: "YYYY-MM-DD",
  timestamp: "YYYY-MM-DD HH:MM",
  timestamptz: "YYYY-MM-DD HH:MM+HH:MM",
};

export interface ReadTypedTemporalOptions {
  /**
   * The column kind whose storable range applies, when it differs from the
   * kind the text is read as (a filter value read as a date for a timestamp
   * column).
   */
  rangeKind?: TypedTemporalKind;
}

export function readTypedTemporal(
  text: string,
  kind: TypedTemporalKind,
  options: ReadTypedTemporalOptions = {},
): TypedTemporalReading {
  const value = text.trim();

  if (value === "") {
    // Only spaces is not an empty cell: refuse it like other unreadable text.
    return text === "" ? { status: "empty" } : blockUnreadable(kind);
  }

  if (/^infinity$/i.test(value)) {
    return {
      calendarDate: null,
      key: "infinity",
      status: "valid",
    };
  }

  if (/^-infinity$/i.test(value)) {
    return {
      calendarDate: null,
      key: "-infinity",
      status: "valid",
    };
  }

  const bcSplit = splitTrailingBc(value);
  const isoMatch = ISO_PATTERN.exec(bcSplit.body);

  if (isoMatch) {
    return readIsoMatch(
      isoMatch,
      kind,
      value,
      bcSplit.bc,
      options.rangeKind ?? kind,
    );
  }

  const otherMatch = OTHER_NUMERIC_DATE_PATTERN.exec(value);

  if (otherMatch) {
    const otherReading = readOtherNumericDate(otherMatch, kind);

    // A suggestion equal to the input means the rest of it (a zone name, a
    // bare hour) is what Studio can't read, so suggesting it again is no help.
    if (
      otherReading.status !== "blocked" ||
      !otherReading.suggestions.includes(value)
    ) {
      return otherReading;
    }
  }

  return blockUnreadable(kind);
}

function blockUnreadable(kind: TypedTemporalKind): TypedTemporalReading {
  return blocked(`Use the format ${FORMATS[kind]}.`);
}

/**
 * Splits off a trailing " BC" without a regex, so a long run of spaces can't
 * make matching slow.
 */
function splitTrailingBc(value: string): { bc: boolean; body: string } {
  if (value.length > 2 && value.slice(-2).toUpperCase() === "BC") {
    const body = value.slice(0, -2);

    if (/\s$/.test(body)) {
      return { bc: true, body: body.trimEnd() };
    }
  }

  return { bc: false, body: value };
}

function readIsoMatch(
  match: RegExpExecArray,
  kind: TypedTemporalKind,
  value: string,
  bc: boolean,
  rangeKind: TypedTemporalKind,
): TypedTemporalReading {
  const [
    ,
    yearText,
    monthText,
    dayText,
    hourText,
    minuteText,
    secondText,
    fractionText,
    offsetText,
  ] = match;

  const date: DateParts = {
    bc,
    day: Number(dayText),
    month: Number(monthText),
    year: Number(yearText),
  };

  if (!Number.isSafeInteger(date.year) || date.year > MAX_READABLE_YEAR) {
    return blocked(
      bc ? FIRST_DAY_MESSAGE : `Years go up to ${getMaxYear(rangeKind)}.`,
    );
  }

  const dateProblem = getDateProblem(date);

  if (dateProblem) {
    return blocked(dateProblem);
  }

  if (kind === "date") {
    const rangeProblem = getRangeProblem(date, rangeKind);

    if (rangeProblem) {
      return blocked(rangeProblem);
    }

    if (hourText !== undefined) {
      return blocked(`No time in this column. Use ${formatIsoDate(date)}.`, [
        formatIsoDate(date),
      ]);
    }

    return {
      calendarDate: toWallClockDate(date),
      key: formatIsoDate(date),
      status: "valid",
    };
  }

  const time: TimeParts = {
    fraction: fractionText ?? "",
    hasSeconds: secondText !== undefined,
    hour: hourText === undefined ? 0 : Number(hourText),
    minute: minuteText === undefined ? 0 : Number(minuteText),
    second: secondText === undefined ? 0 : Number(secondText),
  };

  const timeProblem = getTimeProblem(time);

  if (timeProblem) {
    return blocked(timeProblem);
  }

  if (kind === "timestamp") {
    // A trailing `Z` is what Studio itself shows for these values today
    // (PRS-1460), and Postgres drops it, so it is allowed. Any other offset
    // would be silently dropped too, which is surprising: block it.
    if (offsetText && offsetText.toUpperCase() !== "Z") {
      const withoutOffset = removeOffset(value, offsetText);

      return blocked(`No timezone in this column. Remove ${offsetText}.`, [
        withoutOffset,
      ]);
    }

    // 24:00:00 is midnight on the next day, as Postgres stores it.
    const stored = shiftWallClock(date, time, 0);
    const rangeProblem = getRangeProblem(stored.date, rangeKind);

    if (rangeProblem) {
      return blocked(rangeProblem);
    }

    return {
      calendarDate: toWallClockDate(date, time),
      key: `${formatIsoDate(stored.date)} ${formatIsoTime(stored.time)}`,
      status: "valid",
    };
  }

  // A date alone needs a time as well as an offset.
  if (hourText === undefined) {
    return blockUnreadable(kind);
  }

  if (!offsetText) {
    return blockMissingOffset(value, date, time);
  }

  const offsetMinutes = parseOffsetMinutes(offsetText);

  if (offsetMinutes === null) {
    return blocked(`Offsets go up to ±${MAX_OFFSET_HOURS}:59.`);
  }

  const utc = shiftWallClock(date, time, -offsetMinutes);
  const rangeProblem = getRangeProblem(utc.date, rangeKind);

  if (rangeProblem) {
    return blocked(rangeProblem);
  }

  return {
    calendarDate: toUtcMoment(utc.date, utc.time),
    key: `${formatIsoDate(utc.date)} ${formatIsoTime(utc.time)}Z`,
    status: "valid",
  };
}

function readOtherNumericDate(
  match: RegExpExecArray,
  kind: TypedTemporalKind,
): TypedTemporalReading {
  const [, first, second, third, rest] = match;
  const timeText = rest?.trim() ?? "";
  const withTime = (isoDate: string) =>
    kind === "date" || timeText === "" ? isoDate : `${isoDate} ${timeText}`;

  // Year first (2026/03/04) can only mean one thing.
  if (first!.length === 4) {
    const candidate = toIsoCandidate(first!, second!, third!);

    return candidate
      ? blocked(`Use ${candidate}.`, [withTime(candidate)])
      : blockUnreadable(kind);
  }

  if (third!.length !== 4) {
    return blockUnreadable(kind);
  }

  const dayFirst = toIsoCandidate(third!, second!, first!);
  const monthFirst = toIsoCandidate(third!, first!, second!);
  const candidates = [...new Set([dayFirst, monthFirst])].filter(
    (candidate): candidate is string => candidate !== null,
  );

  if (candidates.length === 0) {
    return blockUnreadable(kind);
  }

  if (candidates.length === 1) {
    return blocked(`Use ${candidates[0]}.`, [withTime(candidates[0]!)]);
  }

  return blocked(
    `Day or month? ${candidates.join(" or ")}`,
    candidates.map(withTime),
  );
}

function blockMissingOffset(
  value: string,
  date: DateParts,
  time: TimeParts,
): TypedTemporalReading {
  const utcSuggestion = addOffset(value, "Z");
  const localOffsets = getLocalOffsets(date, time);

  if (localOffsets === null) {
    return blocked("Add a timezone, e.g. Z.", [utcSuggestion]);
  }

  if (localOffsets.length === 0) {
    return blocked(
      `${formatTimeWords(time)} is skipped here. Add a timezone.`,
      [utcSuggestion],
    );
  }

  if (localOffsets.length > 1) {
    const [earlier, later] = localOffsets.map((offset) => formatOffset(offset));

    return blocked(
      `${formatTimeWords(time)} happens twice: ${earlier} or ${later}?`,
      localOffsets.map((offset) => addOffset(value, formatOffset(offset))),
    );
  }

  if (localOffsets[0] === 0) {
    return blocked("Add a timezone, e.g. Z.", [utcSuggestion]);
  }

  const localOffset = formatOffset(localOffsets[0]!);

  return blocked(`Add a timezone, e.g. ${localOffset} or Z.`, [
    addOffset(value, localOffset),
    utcSuggestion,
  ]);
}

function blocked(
  message: string,
  suggestions: string[] = [],
): TypedTemporalReading {
  return { message, status: "blocked", suggestions };
}

function getDateProblem(date: DateParts): string | null {
  if (date.year === 0) {
    return "There is no year 0.";
  }

  if (date.month < 1 || date.month > 12) {
    return `There is no month ${date.month}.`;
  }

  if (date.day < 1) {
    return "There is no day 0.";
  }

  const daysInMonth = getDaysInMonth(date);

  if (date.day > daysInMonth) {
    const monthName = MONTH_NAMES[date.month - 1]!;

    return date.month === 2
      ? `February ${formatYear(date)} has ${daysInMonth} days.`
      : `${monthName} has ${daysInMonth} days.`;
  }

  return null;
}

/**
 * Whether Postgres can store the date (already moved by 24:00 or an offset):
 * from 24 November 4714 BC, up to the end of year 5874897 for a `date` or
 * 294276 for a timestamp.
 */
function getRangeProblem(
  date: DateParts,
  rangeKind: TypedTemporalKind,
): string | null {
  const days = daysFromCivil(getAstronomicalYear(date), date.month, date.day);
  const maxYear = getMaxYear(rangeKind);

  // Fail closed: a value the arithmetic can't count is not storable.
  if (!Number.isFinite(days)) {
    return date.bc ? FIRST_DAY_MESSAGE : `Years go up to ${maxYear}.`;
  }

  if (days < daysFromCivil(FIRST_DAY.year, FIRST_DAY.month, FIRST_DAY.day)) {
    return FIRST_DAY_MESSAGE;
  }

  return !date.bc && date.year > maxYear ? `Years go up to ${maxYear}.` : null;
}

const FIRST_DAY_MESSAGE = "Dates go back to 4714-11-24 BC.";

function getMaxYear(rangeKind: TypedTemporalKind): number {
  return rangeKind === "date" ? MAX_DATE_YEAR : MAX_TIMESTAMP_YEAR;
}

function getTimeProblem(time: TimeParts): string | null {
  const isEndOfDay =
    time.hour === 24 &&
    time.minute === 0 &&
    time.second === 0 &&
    /^0*$/.test(time.fraction);

  if (time.hour > 23 && !isEndOfDay) {
    return "Hours go up to 23.";
  }

  if (time.minute > 59) {
    return "Minutes go up to 59.";
  }

  if (time.second > 59) {
    return "Seconds go up to 59.";
  }

  if (time.fraction.length > MAX_FRACTION_DIGITS) {
    return `Use at most ${MAX_FRACTION_DIGITS} decimals.`;
  }

  return null;
}

/** The year as astronomers count it: 1 BC is year 0, 2 BC is year -1. */
function getAstronomicalYear(date: Pick<DateParts, "bc" | "year">): number {
  return date.bc ? 1 - date.year : date.year;
}

function getDaysInMonth(date: Pick<DateParts, "bc" | "month" | "year">) {
  if (date.month === 2) {
    const year = getAstronomicalYear(date);
    const isLeapYear =
      mod(year, 4) === 0 && (mod(year, 100) !== 0 || mod(year, 400) === 0);

    return isLeapYear ? 29 : 28;
  }

  return [4, 6, 9, 11].includes(date.month) ? 30 : 31;
}

function mod(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function toIsoCandidate(
  yearText: string,
  monthText: string,
  dayText: string,
): string | null {
  const date: DateParts = {
    bc: false,
    day: Number(dayText),
    month: Number(monthText),
    year: Number(yearText),
  };

  return getDateProblem(date) ? null : formatIsoDate(date);
}

function formatYear(date: Pick<DateParts, "bc" | "year">): string {
  return `${date.year}${date.bc ? " BC" : ""}`;
}

function formatIsoDate(date: DateParts): string {
  return `${String(date.year).padStart(4, "0")}-${pad2(date.month)}-${pad2(
    date.day,
  )}${date.bc ? " BC" : ""}`;
}

function formatIsoTime(time: TimeParts): string {
  return `${pad2(time.hour)}:${pad2(time.minute)}:${pad2(time.second)}.${time.fraction
    .padEnd(MAX_FRACTION_DIGITS, "0")
    .slice(0, MAX_FRACTION_DIGITS)}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatTimeWords(time: TimeParts): string {
  const base = `${pad2(time.hour)}:${pad2(time.minute)}`;
  const fraction = time.fraction.replace(/0+$/, "");

  if (fraction !== "") {
    return `${base}:${pad2(time.second)}.${fraction}`;
  }

  return time.hasSeconds && time.second !== 0
    ? `${base}:${pad2(time.second)}`
    : base;
}

function parseOffsetMinutes(offsetText: string): number | null {
  if (offsetText.toUpperCase() === "Z") {
    return 0;
  }

  const match = /^([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(offsetText);

  if (!match) {
    return null;
  }

  const hours = Number(match[2]);
  const minutes = Number(match[3] ?? "0");

  if (hours > MAX_OFFSET_HOURS || minutes > 59) {
    return null;
  }

  return (match[1] === "-" ? -1 : 1) * (hours * 60 + minutes);
}

/** "+02:00". */
function formatOffset(offsetMinutes: number): string {
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absolute = Math.abs(offsetMinutes);

  return `${sign}${pad2(Math.floor(absolute / 60))}:${pad2(absolute % 60)}`;
}

/** Puts an offset right after the time, before a trailing " BC". */
function addOffset(value: string, offset: string): string {
  const bcMatch = /\s+BC$/i.exec(value);

  return bcMatch
    ? `${value.slice(0, bcMatch.index)}${offset}${bcMatch[0]}`
    : `${value}${offset}`;
}

function removeOffset(value: string, offsetText: string): string {
  const index = value.lastIndexOf(offsetText);

  return `${value.slice(0, index).trimEnd()}${value.slice(index + offsetText.length)}`;
}

/**
 * Moves a wall-clock date and time by whole minutes, with a proleptic
 * Gregorian calendar (the one Postgres uses), independent of any timezone and
 * of the JS Date range (Postgres stores years up to 294276).
 */
function shiftWallClock(
  date: DateParts,
  time: TimeParts,
  minutes: number,
): { date: DateParts; time: TimeParts } {
  const days = daysFromCivil(getAstronomicalYear(date), date.month, date.day);
  const totalMinutes = time.hour * 60 + time.minute + minutes;
  const dayShift = Math.floor(totalMinutes / 1440);
  const minuteOfDay = totalMinutes - dayShift * 1440;
  const civil = civilFromDays(days + dayShift);
  const bc = civil.year <= 0;

  return {
    date: {
      bc,
      day: civil.day,
      month: civil.month,
      year: bc ? 1 - civil.year : civil.year,
    },
    time: {
      ...time,
      hour: Math.floor(minuteOfDay / 60),
      minute: minuteOfDay % 60,
    },
  };
}

/** Days since 1970-01-01 for an astronomical year (H. Hinnant's algorithm). */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const monthIndex = (month + 9) % 12;
  const dayOfYear = Math.floor((153 * monthIndex + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 +
    Math.floor(yearOfEra / 4) -
    Math.floor(yearOfEra / 100) +
    dayOfYear;

  return era * 146_097 + dayOfEra - 719_468;
}

function civilFromDays(days: number): {
  day: number;
  month: number;
  year: number;
} {
  const shifted = days + 719_468;
  const era = Math.floor(shifted / 146_097);
  const dayOfEra = shifted - era * 146_097;
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1460) +
      Math.floor(dayOfEra / 36_524) -
      Math.floor(dayOfEra / 146_096)) /
      365,
  );
  const dayOfYear =
    dayOfEra -
    (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthIndex = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * monthIndex + 2) / 5) + 1;
  const month = monthIndex < 10 ? monthIndex + 3 : monthIndex - 9;
  const year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0);

  return { day, month, year };
}

/**
 * The offsets the viewer's own timezone has at this wall-clock time: one
 * normally, none in a spring-forward gap, two in a fall-back overlap (earlier
 * moment first). `null` when a JS Date cannot represent the date.
 */
function getLocalOffsets(date: DateParts, time: TimeParts): number[] | null {
  if (date.bc || date.year > 275_000) {
    return null;
  }

  const wallClockAsUtc = new Date(0);
  wallClockAsUtc.setUTCFullYear(date.year, date.month - 1, date.day);
  wallClockAsUtc.setUTCHours(time.hour, time.minute, time.second, 0);
  const wallClockMs = wallClockAsUtc.getTime();
  const dayMs = 24 * 60 * 60 * 1000;

  // An offset with seconds (local mean time, e.g. Paris before 1911) can't be
  // written as +HH:MM: offer only UTC.
  const probe = new Date(wallClockMs);

  if (probe.getSeconds() !== probe.getUTCSeconds()) {
    return null;
  }

  const candidateOffsets = new Set(
    [-dayMs, 0, dayMs].map(
      (delta) => -new Date(wallClockMs + delta).getTimezoneOffset(),
    ),
  );

  // Every wall-clock field must come back as typed.
  const expected = shiftWallClock(date, time, 0);
  const matching = [...candidateOffsets].filter((offset) => {
    const moment = new Date(wallClockMs - offset * 60_000);

    return (
      Number.isInteger(offset) &&
      -moment.getTimezoneOffset() === offset &&
      moment.getFullYear() === expected.date.year &&
      moment.getMonth() + 1 === expected.date.month &&
      moment.getDate() === expected.date.day &&
      moment.getHours() === expected.time.hour &&
      moment.getMinutes() === expected.time.minute &&
      moment.getSeconds() === time.second
    );
  });

  // The earlier moment has the larger offset.
  return matching.sort((a, b) => b - a);
}

function toWallClockDate(date: DateParts, time?: TimeParts): Date | null {
  if (date.bc || date.year > 275_000) {
    return null;
  }

  const result = new Date(0);
  result.setFullYear(date.year, date.month - 1, date.day);
  result.setHours(
    time?.hour ?? 0,
    time?.minute ?? 0,
    time?.second ?? 0,
    Number(`0.${time?.fraction ?? ""}`) * 1000,
  );

  return result;
}

function toUtcMoment(date: DateParts, time: TimeParts): Date | null {
  if (date.bc || date.year > 275_000) {
    return null;
  }

  const result = new Date(0);
  result.setUTCFullYear(date.year, date.month - 1, date.day);
  result.setUTCHours(
    time.hour,
    time.minute,
    time.second,
    Number(`0.${time.fraction}`) * 1000,
  );

  return result;
}
