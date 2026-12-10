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
      /** The value in words, e.g. "Wednesday 4 March 2026". */
      preview: string;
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

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const ISO_PATTERN =
  /^(\d{4,})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d+))?)?\s*(Z|[+-]\d{1,2}(?::?\d{2})?)?)?(\s+BC)?$/i;

const OTHER_NUMERIC_DATE_PATTERN =
  /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})((?:[T ]|\s+).*)?$/i;

/** Postgres keeps at most microseconds. */
const MAX_FRACTION_DIGITS = 6;
/** Postgres accepts offsets up to ±15:59. */
const MAX_OFFSET_HOURS = 15;

export function getTypedTemporalKind(format: string): TypedTemporalKind {
  if (format.includes("Z")) {
    return "timestamptz";
  }

  return format.includes(":") ? "timestamp" : "date";
}

export interface ReadTypedTemporalOptions {
  /** The example the messages show, e.g. the cell's stored value. */
  example?: string;
}

export function readTypedTemporal(
  text: string,
  kind: TypedTemporalKind,
  options: ReadTypedTemporalOptions = {},
): TypedTemporalReading {
  const value = text.trim();
  const example = options.example ?? getDefaultExample(kind);

  if (value === "") {
    return { status: "empty" };
  }

  if (/^infinity$/i.test(value)) {
    return {
      calendarDate: null,
      key: "infinity",
      preview: "infinity: later than every other value",
      status: "valid",
    };
  }

  if (/^-infinity$/i.test(value)) {
    return {
      calendarDate: null,
      key: "-infinity",
      preview: "-infinity: earlier than every other value",
      status: "valid",
    };
  }

  const isoMatch = ISO_PATTERN.exec(value);

  if (isoMatch) {
    return readIsoMatch(isoMatch, kind, value);
  }

  const otherMatch = OTHER_NUMERIC_DATE_PATTERN.exec(value);

  if (otherMatch) {
    const otherReading = readOtherNumericDate(otherMatch, kind, example);

    // A suggestion equal to the input means the rest of it (a zone name, a
    // bare hour) is what Studio can't read, so suggesting it again is no help.
    if (
      otherReading.status !== "blocked" ||
      !otherReading.suggestions.includes(value)
    ) {
      return otherReading;
    }
  }

  return blockUnreadable(example);
}

function blockUnreadable(example: string): TypedTemporalReading {
  return blocked(`Not a date Studio can read. Write it like ${example}.`);
}

function readIsoMatch(
  match: RegExpExecArray,
  kind: TypedTemporalKind,
  value: string,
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
    bcText,
  ] = match;

  const date: DateParts = {
    bc: Boolean(bcText),
    day: Number(dayText),
    month: Number(monthText),
    year: Number(yearText),
  };

  const dateProblem = getDateProblem(date);

  if (dateProblem) {
    return blocked(dateProblem);
  }

  const dateWords = formatDateWords(date);

  if (kind === "date") {
    if (hourText !== undefined) {
      return blocked(
        `This column has no time. Remove it: ${formatIsoDate(date)}.`,
        [formatIsoDate(date)],
      );
    }

    return {
      calendarDate: toWallClockDate(date),
      key: formatIsoDate(date),
      preview: dateWords,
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

  const timeWords = formatTimeWords(time);

  if (kind === "timestamp") {
    // A trailing `Z` is what Studio itself shows for these values today
    // (PRS-1460), and Postgres drops it, so it is allowed. Any other offset
    // would be silently dropped too, which is surprising: block it.
    if (offsetText && offsetText.toUpperCase() !== "Z") {
      const withoutOffset = removeOffset(value, offsetText);

      return blocked(
        `This column has no timezone. Remove ${offsetText}: ${withoutOffset}.`,
        [withoutOffset],
      );
    }

    return {
      calendarDate: toWallClockDate(date, time),
      key: `${formatIsoDate(date)} ${formatIsoTime(time)}`,
      preview: `${dateWords}, ${timeWords} (no timezone)`,
      status: "valid",
    };
  }

  if (!offsetText) {
    return blockMissingOffset(
      value,
      date,
      time,
      formatDayMonthYear(date),
      timeWords,
    );
  }

  const offsetMinutes = parseOffsetMinutes(offsetText);

  if (offsetMinutes === null) {
    return blocked(
      `Offsets go from -${MAX_OFFSET_HOURS}:59 to +${MAX_OFFSET_HOURS}:59.`,
    );
  }

  const utc = shiftWallClock(date, time, -offsetMinutes);
  const utcTimeWords = formatTimeWords(utc.time);
  const preview =
    offsetMinutes === 0
      ? `${dateWords}, ${timeWords} UTC`
      : `${dateWords}, ${timeWords} at ${formatOffset(offsetMinutes, "UTC")} (${
          isSameDate(date, utc.date)
            ? utcTimeWords
            : `${formatDateWords(utc.date)}, ${utcTimeWords}`
        } UTC)`;

  return {
    calendarDate: toUtcMoment(utc.date, utc.time),
    key: `${formatIsoDate(utc.date)} ${formatIsoTime(utc.time)}Z`,
    preview,
    status: "valid",
  };
}

function readOtherNumericDate(
  match: RegExpExecArray,
  kind: TypedTemporalKind,
  example: string,
): TypedTemporalReading {
  const [, first, second, third, rest] = match;
  const timeText = rest?.trim() ?? "";
  const withTime = (isoDate: string) =>
    kind === "date" || timeText === "" ? isoDate : `${isoDate} ${timeText}`;

  // Year first (2026/03/04) can only mean one thing.
  if (first!.length === 4) {
    const candidate = toIsoCandidate(first!, second!, third!);

    return candidate
      ? blocked(`Write it as year-month-day: ${withTime(candidate)}.`, [
          withTime(candidate),
        ])
      : blockUnreadable(example);
  }

  if (third!.length !== 4) {
    return blocked(`Write the full year, like ${example}.`);
  }

  const dayFirst = toIsoCandidate(third!, second!, first!);
  const monthFirst = toIsoCandidate(third!, first!, second!);
  const candidates = [...new Set([dayFirst, monthFirst])].filter(
    (candidate): candidate is string => candidate !== null,
  );

  if (candidates.length === 0) {
    return blockUnreadable(example);
  }

  if (candidates.length === 1) {
    return blocked(`Write it as year-month-day: ${withTime(candidates[0]!)}.`, [
      withTime(candidates[0]!),
    ]);
  }

  const described = candidates.map(
    (candidate) =>
      `${withTime(candidate)} for ${formatShortDateWords(candidate)}`,
  );

  return blocked(
    `Day or month first? Write ${described.join(" or ")}.`,
    candidates.map(withTime),
  );
}

function blockMissingOffset(
  value: string,
  date: DateParts,
  time: TimeParts,
  dateWords: string,
  timeWords: string,
): TypedTemporalReading {
  const utcSuggestion = addOffset(value, "Z");
  const localOffsets = getLocalOffsets(date, time);

  if (localOffsets === null) {
    return blocked(`Add a timezone, like ${utcSuggestion} (UTC).`, [
      utcSuggestion,
    ]);
  }

  if (localOffsets.length === 0) {
    return blocked(
      `${timeWords} doesn't exist here on ${dateWords} (clocks go forward). Try ${utcSuggestion}.`,
      [utcSuggestion],
    );
  }

  if (localOffsets.length > 1) {
    const [earlier, later] = localOffsets.map((offset) =>
      addOffset(value, formatOffset(offset)),
    );

    return blocked(
      `${timeWords} happens twice here on ${dateWords}. Write ${earlier} or ${later}.`,
      [earlier!, later!],
    );
  }

  const localSuggestion = addOffset(value, formatOffset(localOffsets[0]!));

  if (localOffsets[0] === 0) {
    return blocked(`Add a timezone, like ${utcSuggestion}.`, [utcSuggestion]);
  }

  return blocked(
    `Add a timezone: ${localSuggestion} (yours) or ${utcSuggestion} (UTC).`,
    [localSuggestion, utcSuggestion],
  );
}

function blocked(
  message: string,
  suggestions: string[] = [],
): TypedTemporalReading {
  return { message, status: "blocked", suggestions };
}

function getDefaultExample(kind: TypedTemporalKind): string {
  if (kind === "date") {
    return "2026-03-04";
  }

  return kind === "timestamp" ? "2026-03-04 10:00" : "2026-03-04 10:00+02:00";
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
    return `Seconds take at most ${MAX_FRACTION_DIGITS} decimal places.`;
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

/** `null` for dates a JS Date cannot hold (beyond year 275760). */
function getWeekday(date: DateParts): string | null {
  const utc = new Date(0);
  utc.setUTCFullYear(getAstronomicalYear(date), date.month - 1, date.day);

  return WEEKDAY_NAMES[utc.getUTCDay()] ?? null;
}

function formatDateWords(date: DateParts): string {
  const weekday = getWeekday(date);

  return `${weekday ? `${weekday} ` : ""}${date.day} ${MONTH_NAMES[date.month - 1]} ${formatYear(date)}`;
}

/** "29 March 2026", without the weekday. */
function formatDayMonthYear(date: DateParts): string {
  return `${date.day} ${MONTH_NAMES[date.month - 1]} ${formatYear(date)}`;
}

function formatShortDateWords(isoDate: string): string {
  const [, month, day] = isoDate.split("-").map(Number);

  return `${day} ${MONTH_NAMES[month! - 1]}`;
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

function isSameDate(a: DateParts, b: DateParts): boolean {
  return (
    a.year === b.year && a.month === b.month && a.day === b.day && a.bc === b.bc
  );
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

/** "+02:00", or with a prefix "UTC+02:00". */
function formatOffset(offsetMinutes: number, prefix = ""): string {
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absolute = Math.abs(offsetMinutes);

  return `${prefix}${sign}${pad2(Math.floor(absolute / 60))}:${pad2(absolute % 60)}`;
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
 * Gregorian calendar (the one Postgres uses), independent of any timezone.
 */
function shiftWallClock(
  date: DateParts,
  time: TimeParts,
  minutes: number,
): { date: DateParts; time: TimeParts } {
  const moment = new Date(0);
  moment.setUTCFullYear(getAstronomicalYear(date), date.month - 1, date.day);
  moment.setUTCHours(time.hour, time.minute + minutes, time.second, 0);

  const astronomicalYear = moment.getUTCFullYear();
  const bc = astronomicalYear <= 0;

  return {
    date: {
      bc,
      day: moment.getUTCDate(),
      month: moment.getUTCMonth() + 1,
      year: bc ? 1 - astronomicalYear : astronomicalYear,
    },
    time: {
      ...time,
      hour: moment.getUTCHours(),
      minute: moment.getUTCMinutes(),
      second: moment.getUTCSeconds(),
    },
  };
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

  const candidateOffsets = new Set(
    [-dayMs, 0, dayMs].map(
      (delta) => -new Date(wallClockMs + delta).getTimezoneOffset(),
    ),
  );

  const matching = [...candidateOffsets].filter((offset) => {
    const moment = new Date(wallClockMs - offset * 60_000);

    return (
      -moment.getTimezoneOffset() === offset &&
      moment.getHours() === (time.hour === 24 ? 0 : time.hour) &&
      moment.getMinutes() === time.minute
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

/**
 * An example to show in messages, built from the cell's stored value so it is
 * a value the person may actually want, e.g. "2026-02-03" or
 * "2026-07-15 10:00Z". `undefined` when the stored value gives none.
 */
export function getTypedTemporalExample(
  storedValue: string,
  kind: TypedTemporalKind,
): string | undefined {
  const reading = readTypedTemporal(storedValue, kind);

  if (reading.status !== "valid" || !/^\d{4}-/.test(reading.key)) {
    return undefined;
  }

  if (reading.key.endsWith(" BC")) {
    return undefined;
  }

  if (kind === "date") {
    return reading.key;
  }

  const minutes = reading.key.slice(0, 16);

  return kind === "timestamptz" ? `${minutes}Z` : minutes;
}

/** The quiet format hint shown while a value is being typed. */
export function getTypedTemporalHint(
  kind: TypedTemporalKind,
  example = getDefaultExample(kind),
): string {
  return kind === "timestamptz"
    ? `Year-month-day and a timezone, like ${example}`
    : `Year-month-day, like ${example}`;
}
