import dayjs from "dayjs";
import localeData from "dayjs/plugin/localeData";
import { useEffect, useMemo, useState } from "react";

import type { Column } from "../../../data/adapter";
import { getDate0 } from "../../../data/defaults";
import { Calendar } from "../../components/ui/calendar";
import { Input } from "../../components/ui/input";
import { usePopoverActions } from "../../components/ui/popover-cell";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { useStableUiStateKey, useUiState } from "../../hooks/use-ui-state";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
import {
  getTypedTemporalExample,
  getTypedTemporalHint,
  getTypedTemporalKind,
  readTypedTemporal,
  type TypedTemporalKind,
} from "./typed-temporal";
import { useInput } from "./use-input";

dayjs.extend(localeData);

export interface DateInputProps {
  column: Column;
  context: "edit" | "insert";
  onNavigate?: (direction: CellEditNavigationDirection) => void;
  onSubmit: (value: string | null | undefined) => void;
  readonly: boolean;
  showSaveAction?: boolean;
  /**
   * Open with an empty draft instead of the stored value. Set when the user
   * pressed Backspace or Delete on the cell, so confirming clears it.
   */
  startEmpty?: boolean;
  value: unknown;
}

const MONTHS = dayjs.months();

/**
 * How long typing must pause before a reason a draft can't be saved appears.
 * While typing, a half-written date is not an error; Enter shows it at once.
 */
export const DATE_INPUT_PROBLEM_DELAY_MS = 1000;

const MIN_JS_DATE = new Date(0);
// this is smaller than `Number.MAX_SAFE_INTEGER`, which produces 'invalid date'.
// TODO: use column.datatype limits dynamically when implemented and available.
const MAX_JS_DATE = new Date(8_640_000_000_000_000);

function getLocalUtcOffsetLabel(date: Date = new Date()): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absoluteMinutes = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absoluteMinutes / 60)).padStart(2, "0");
  const minutes = String(absoluteMinutes % 60).padStart(2, "0");

  return `UTC${sign}${hours}:${minutes}`;
}

/**
 * Identifies a value for change detection without a JS Date round trip: the
 * same date, wall-clock time or moment typed two ways compares equal, and a
 * `timestamp` is compared as the wall-clock time written, never through the
 * browser's timezone. Text Studio can't read is compared as typed.
 */
function getComparableDateValue(
  value: string,
  kind: TypedTemporalKind,
): string {
  const reading = readTypedTemporal(value, kind);

  return reading.status === "valid" ? reading.key : value.trim();
}

/**
 * The calendar's date for a value: the wall-clock parts as typed for `date`
 * and `timestamp` columns, or the moment for `timestamptz`. Never a dayjs
 * parse, which rolls impossible dates over and reads a trailing `Z` on a
 * `timestamp` through the browser's timezone.
 */
function getCalendarDate(value: string, kind: TypedTemporalKind): Date | null {
  const reading = readTypedTemporal(value, kind);

  return reading.status === "valid" ? reading.calendarDate : null;
}

export function DateInput(props: DateInputProps) {
  const {
    column,
    context,
    onNavigate,
    onSubmit,
    readonly,
    showSaveAction,
    startEmpty,
    value,
  } = props;
  const { datatype, defaultValue, fkColumn, isRequired } = column;
  const { format, group } = datatype;

  if (!format) {
    throw new Error("DateInput requires a format in the datatype.");
  }

  const kind = getTypedTemporalKind(format);

  const valueAsString =
    value == null
      ? isRequired && !fkColumn
        ? getDate0(format)
        : ""
      : String(value);

  const emptyValue =
    context === "insert" && defaultValue != null
      ? undefined
      : isRequired && !fkColumn
        ? getDate0(format)
        : null;

  const initialSelectedDate = useMemo(() => {
    const calendarDate = getCalendarDate(valueAsString, kind);

    if (calendarDate) {
      return calendarDate;
    }

    // A stored value came from the database, so it is a real date even in a
    // shape the strict reader declines; dayjs only places the calendar.
    const date = dayjs(valueAsString);

    return date.isValid() ? date.toDate() : new Date();
  }, [kind, valueAsString]);
  const statePrefix = useStableUiStateKey("date-input");
  const [selectedDate, setSelectedDate] = useUiState<Date | undefined>(
    `${statePrefix}:selected-date`,
    // An empty draft has no day selected. Otherwise a click on the stored
    // day, meant to restore it, would deselect it and saving would stage
    // the empty value.
    startEmpty ? undefined : initialSelectedDate,
    { cleanupOnUnmount: true },
  );
  const [currentMonth, setCurrentMonth] = useUiState<Date>(
    `${statePrefix}:current-month`,
    initialSelectedDate,
    { cleanupOnUnmount: true },
  );
  const [hourValue, setHourValue] = useUiState<string>(
    `${statePrefix}:hour`,
    dayjs(initialSelectedDate).format("HH"),
    { cleanupOnUnmount: true },
  );
  const [minuteValue, setMinuteValue] = useUiState<string>(
    `${statePrefix}:minute`,
    dayjs(initialSelectedDate).format("mm"),
    { cleanupOnUnmount: true },
  );
  const [secondValue, setSecondValue] = useUiState<string>(
    `${statePrefix}:second`,
    dayjs(initialSelectedDate).format("ss"),
    { cleanupOnUnmount: true },
  );

  const {
    handleOnChange: baseHandleOnChange,
    setValue,
    value: inputValue,
  } = useInput({
    initialValue: startEmpty ? "" : valueAsString,
    stateKey: `${statePrefix}:input`,
  });

  const hasTimePrecision = group === "time" || format.includes(":");
  // Only what the user typed is checked. The stored value came from the
  // database, which already accepted it, even in a shape Studio would not
  // accept as input (a MySQL DATE arrives with a time part, PRS-1256).
  const isUntouched = inputValue === valueAsString;
  const example = useMemo(
    () => getTypedTemporalExample(valueAsString, kind),
    [kind, valueAsString],
  );
  const typedReading = readTypedTemporal(inputValue, kind, { example });
  const reading =
    isUntouched && typedReading.status === "blocked"
      ? ({ status: "empty" } as const)
      : typedReading;
  const isBlocked = reading.status === "blocked";
  const [isProblemVisible, setIsProblemVisible] = useState(false);
  const localTimezoneLabel = getLocalUtcOffsetLabel(selectedDate ?? new Date());

  const handleOnChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    baseHandleOnChange(event);
    setIsProblemVisible(false);

    try {
      // Only a value Studio can read moves the calendar, so it never jumps to
      // a rolled-over date such as 2 March for "2026-02-30".
      const newDate = getCalendarDate(event.target.value, kind);

      if (!newDate) {
        return;
      }

      const newValue = dayjs(newDate);

      setSelectedDate(newDate);
      setCurrentMonth(newDate);

      if (hasTimePrecision) {
        setHourValue(newValue.format("HH"));
        setMinuteValue(newValue.format("mm"));
        setSecondValue(newValue.format("ss"));
      }
    } catch {
      // noop
    }
  };

  const handleCalendarSelect = (date: Date | undefined) => {
    if (!date) {
      return;
    }

    let newSelectedDate = dayjs(date);

    if (hasTimePrecision) {
      // After a clear, a picked day keeps the stored time of day.
      const timeSourceNativeDate =
        selectedDate ?? (startEmpty ? initialSelectedDate : new Date());
      const timeSourceDate = dayjs(timeSourceNativeDate);

      newSelectedDate = newSelectedDate
        .hour(timeSourceDate.hour())
        .minute(timeSourceDate.minute())
        .second(timeSourceDate.second())
        .millisecond(timeSourceDate.millisecond());

      if (selectedDate == null) {
        setHourValue(timeSourceDate.format("HH"));
        setMinuteValue(timeSourceDate.format("mm"));
        setSecondValue(timeSourceDate.format("ss"));
        // TODO: handle milliseconds.
      }
    }

    const newSelectedNativeDate = newSelectedDate.toDate();

    setSelectedDate(newSelectedNativeDate);
    setCurrentMonth(newSelectedNativeDate);
    setValue(newSelectedDate.format(format));
  };

  const { handleCancel, handleKeyDown, handleSave } = usePopoverActions({
    onNavigate,
    onSave: () => {
      // An impossible, ambiguous or offset-less value is never staged: the
      // editor stays open and the reason is shown under the input.
      if (inputValue && isBlocked) {
        setIsProblemVisible(true);

        return "block";
      }

      const formattedInputValue =
        !inputValue && isRequired && !fkColumn
          ? getComparableDateValue(getDate0(format), kind)
          : getComparableDateValue(inputValue, kind);
      const formattedValue = getComparableDateValue(valueAsString, kind);

      if (formattedInputValue !== formattedValue) {
        onSubmit(!inputValue ? emptyValue : inputValue);

        return true;
      }

      return false;
    },
  });

  const currentMonthValue = currentMonth.getMonth().toString();

  const [yearValue, setYearValue] = useUiState<string>(
    `${statePrefix}:year`,
    currentMonth.getFullYear().toString(),
    { cleanupOnUnmount: true },
  );

  // TODO: simplify this function
  const updateDateFromInputs = (
    newDateParts: Partial<{
      year: number;
      month: number;
      day: number;
      hour: number;
      minute: number;
      second: number;
    }>,
  ) => {
    // With no day selected (an empty value, or an editor opened empty), work
    // from the month on screen. `dayjs(undefined)` would mean today.
    let baseDate = dayjs(selectedDate ?? currentMonth);

    if (
      selectedDate &&
      (newDateParts.hour !== undefined ||
        newDateParts.minute !== undefined ||
        newDateParts.second !== undefined) &&
      newDateParts.year === undefined &&
      newDateParts.month === undefined &&
      newDateParts.day === undefined
    ) {
      baseDate = dayjs(selectedDate);
    } else if (
      !selectedDate &&
      (newDateParts.hour !== undefined ||
        newDateParts.minute !== undefined ||
        newDateParts.second !== undefined)
    ) {
      // if no date is selected, but time is changed, use the current view of the calendar for date part
      baseDate = dayjs(currentMonth);
    }

    const newDate = baseDate
      .set("year", newDateParts.year ?? baseDate.year())
      .set("month", newDateParts.month ?? baseDate.month()) // month is 0-indexed for dayjs
      .set("date", newDateParts.day ?? baseDate.date())
      .set(
        "hour",
        newDateParts.hour ?? (hasTimePrecision ? baseDate.hour() : 0),
      )
      .set(
        "minute",
        newDateParts.minute ?? (hasTimePrecision ? baseDate.minute() : 0),
      )
      .set(
        "second",
        newDateParts.second ?? (hasTimePrecision ? baseDate.second() : 0),
      );

    setSelectedDate(newDate.toDate());
    // setCurrentMonth should only be updated if year or month changes, not just time
    if (newDateParts.year !== undefined || newDateParts.month !== undefined) {
      setCurrentMonth(newDate.toDate());
    }

    setValue(newDate.format(format));

    if (newDateParts.year !== undefined)
      setYearValue(String(newDateParts.year));
    if (hasTimePrecision) {
      if (newDateParts.hour !== undefined)
        setHourValue(String(newDateParts.hour).padStart(2, "0"));
      if (newDateParts.minute !== undefined)
        setMinuteValue(String(newDateParts.minute).padStart(2, "0"));
      if (newDateParts.second !== undefined)
        setSecondValue(String(newDateParts.second).padStart(2, "0"));
    }
  };

  const handleYearChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newYearStr = e.target.value;

    setYearValue(newYearStr);

    const newYear = Number(newYearStr);

    if (
      newYear >= MIN_JS_DATE.getFullYear() &&
      newYear <= MAX_JS_DATE.getFullYear()
    ) {
      updateDateFromInputs({ year: newYear });
    }
  };

  // TODO: simplify this function
  const handleTimeChange = (
    part: "hour" | "minute" | "second",
    value: string,
  ) => {
    const numericValue = parseInt(value);
    if (isNaN(numericValue)) return;

    const newHour = part === "hour" ? numericValue : parseInt(hourValue);
    const newMinute = part === "minute" ? numericValue : parseInt(minuteValue);
    const newSecond = part === "second" ? numericValue : parseInt(secondValue);

    if (part === "hour") setHourValue(value.padStart(2, "0"));
    if (part === "minute") setMinuteValue(value.padStart(2, "0"));
    if (part === "second") setSecondValue(value.padStart(2, "0"));

    // Update only if the value is a complete number for that part
    const isCompleteHour =
      part === "hour" &&
      value.length >= 1 &&
      numericValue >= 0 &&
      numericValue <= 23;
    const isCompleteMinute =
      part === "minute" &&
      value.length >= 1 &&
      numericValue >= 0 &&
      numericValue <= 59;
    const isCompleteSecond =
      part === "second" &&
      value.length >= 1 &&
      numericValue >= 0 &&
      numericValue <= 59;

    if (
      (part === "hour" && isCompleteHour) ||
      (part === "minute" && isCompleteMinute) ||
      (part === "second" && isCompleteSecond)
    ) {
      updateDateFromInputs({
        hour: newHour,
        minute: newMinute,
        second: newSecond,
      });
    }
  };

  // The reason a draft is blocked appears once typing pauses.
  useEffect(() => {
    if (!isBlocked || isProblemVisible) {
      return;
    }

    const timer = window.setTimeout(
      () => setIsProblemVisible(true),
      DATE_INPUT_PROBLEM_DELAY_MS,
    );

    return () => window.clearTimeout(timer);
  }, [inputValue, isBlocked, isProblemVisible]);

  useEffect(() => {
    if (!selectedDate) {
      return;
    }

    const date = dayjs(selectedDate);

    setYearValue(date.year().toString());

    if (hasTimePrecision) {
      setHourValue(date.format("HH"));
      setMinuteValue(date.format("mm"));
      setSecondValue(date.format("ss"));
    }
  }, [hasTimePrecision, selectedDate]);

  useEffect(() => {
    if (!currentMonth || selectedDate) {
      return;
    }

    setYearValue(currentMonth.getFullYear().toString());
  }, [currentMonth, selectedDate]);

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div onKeyDown={handleKeyDown}>
      <div className="flex items-center pr-(--studio-cell-spacing)">
        <Input
          aria-describedby="date-input-reading"
          aria-invalid={isBlocked ? true : undefined}
          aria-required={isRequired}
          className="cell-input-leading border-none shadow-none focus-visible:ring-0 resize-none px-(--studio-cell-spacing)"
          onChange={handleOnChange}
          placeholder={format}
          required={isRequired}
          type="text"
          value={inputValue}
        />
      </div>
      {/*
        One fixed slot for the preview, the format hint or the reason a draft
        can't be saved, so the editor never changes size as you type. Zero
        width plus full minimum width keeps long text from widening it.
      */}
      <div
        className="h-14 w-0 min-w-full overflow-hidden px-(--studio-cell-spacing) pb-2 text-xs leading-4"
        data-testid="date-input-reading"
        id="date-input-reading"
      >
        {reading.status === "valid" ? (
          <p
            className="line-clamp-3 text-muted-foreground"
            data-testid="date-input-preview"
          >
            {reading.preview}
          </p>
        ) : reading.status === "blocked" && isProblemVisible ? (
          <p className="line-clamp-3 text-destructive" role="alert">
            {reading.message}
          </p>
        ) : (
          <p className="line-clamp-3 text-muted-foreground">
            {getTypedTemporalHint(kind, example)}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2 border-t border-border-weak px-3 pt-2 pb-3">
        <div className="flex items-center justify-between gap-2">
          <Select
            onValueChange={(value) =>
              updateDateFromInputs({ month: parseInt(value) })
            }
            value={currentMonthValue}
          >
            <SelectTrigger className="h-8 w-auto gap-1 border-transparent bg-transparent px-2 text-sm font-medium hover:bg-secondary">
              <SelectValue placeholder="Month" />
            </SelectTrigger>
            <SelectContent>
              {MONTHS.map((month, index) => (
                <SelectItem key={index} value={String(index)}>
                  {month}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            className="h-8 w-16 border-transparent bg-transparent text-center text-sm font-medium tabular-nums shadow-none hover:bg-secondary focus-visible:bg-secondary [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            max={MAX_JS_DATE.getFullYear()}
            min={MIN_JS_DATE.getFullYear()}
            onChange={handleYearChange}
            placeholder="YYYY"
            type="number"
            value={yearValue}
          />
        </div>
        <Calendar
          captionLayout="dropdown"
          className="w-full"
          disabled={readonly}
          endMonth={MAX_JS_DATE}
          // Always six week rows, so the editor keeps its size when a typed
          // date moves the calendar to a month with fewer weeks.
          fixedWeeks
          mode="single"
          month={currentMonth}
          onMonthChange={setCurrentMonth}
          onSelect={handleCalendarSelect}
          selected={selectedDate}
          startMonth={MIN_JS_DATE}
        />
        {hasTimePrecision && (
          // One quiet time field (HH:mm:ss) with the zone beside it.
          <div className="flex items-center justify-between gap-2 border-t border-border-weak pt-2">
            <div className="inline-flex h-8 items-center rounded-md px-0.5 transition-colors hover:bg-secondary focus-within:bg-secondary">
              <Input
                className="h-7 w-7 rounded-sm border-0 bg-transparent px-0 text-center font-mono text-xs tabular-nums shadow-none focus-visible:bg-background [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                type="number"
                value={hourValue}
                onChange={(e) => handleTimeChange("hour", e.target.value)}
                placeholder="HH"
                min={0}
                max={23}
                maxLength={2}
                disabled={readonly}
              />
              <span className="text-xs text-muted-foreground">:</span>
              <Input
                className="h-7 w-7 rounded-sm border-0 bg-transparent px-0 text-center font-mono text-xs tabular-nums shadow-none focus-visible:bg-background [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                type="number"
                value={minuteValue}
                onChange={(e) => handleTimeChange("minute", e.target.value)}
                placeholder="mm"
                min={0}
                max={59}
                maxLength={2}
                disabled={readonly}
              />
              <span className="text-xs text-muted-foreground">:</span>
              <Input
                className="h-7 w-7 rounded-sm border-0 bg-transparent px-0 text-center font-mono text-xs tabular-nums shadow-none focus-visible:bg-background [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                type="number"
                value={secondValue}
                onChange={(e) => handleTimeChange("second", e.target.value)}
                placeholder="ss"
                min={0}
                max={59}
                maxLength={2}
                disabled={readonly}
              />
              {/* TODO: milliseconds. */}
            </div>
            {kind === "timestamptz" && (
              <p className="text-[11px] leading-4 text-muted-foreground">
                Editing in local time ({localTimezoneLabel})
              </p>
            )}
          </div>
        )}
      </div>
      <InputActions
        disabled={readonly || isBlocked}
        onCancel={handleCancel}
        onSave={handleSave}
        saveText={
          !inputValue
            ? `Set to ${emptyValue === null ? "NULL" : emptyValue === undefined ? "default value" : "Date(0)"}`
            : undefined
        }
        showSave={showSaveAction}
      />
    </div>
  );
}
