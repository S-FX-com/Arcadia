// Local calendar dates and Graph instants are different types of values.
// Use UTC only for arithmetic on date labels and Intl for zone conversion.
export const SCHEDULE_ZONE = "America/New_York";

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const instantPattern = /^(\d{4}-\d{2}-\d{2})T(\d\d:\d\d):[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export function calendarDate(value: string): Date | null {
  if (!datePattern.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value ? date : null;
}

export function shiftCalendarDate(value: string, days: number): string {
  const date = calendarDate(value);
  if (!date) throw new RangeError("Invalid calendar date");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function graphInstant(value: unknown): number {
  if (typeof value !== "string") return NaN;
  const match = instantPattern.exec(value);
  if (!match || !calendarDate(match[1]!) || !clockPattern.test(match[2]!)) return NaN;
  return Date.parse(value);
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(instant: number, zone: string): string {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    formatters.set(zone, formatter);
  }
  const fields = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${fields.year!.padStart(4, "0")}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`;
}

export function localDate(now: Date, zone = SCHEDULE_ZONE): string {
  return wallClock(+now, zone).slice(0, 10);
}

/** Returns null for a skipped or repeated wall clock. Offsets on both
 * sides of an Eastern DST transition produce every possible candidate. */
export function easternInstant(date: string, clock: string): number | null {
  if (!calendarDate(date) || !clockPattern.test(clock)) return null;
  const target = `${date}T${clock}`;
  const asUtc = Date.parse(`${target}:00Z`);
  const offsets = new Set<number>();
  for (const minutes of [-1440, 0, 1440]) {
    const probe = asUtc + minutes * 60_000;
    offsets.add(Date.parse(`${wallClock(probe, SCHEDULE_ZONE)}:00Z`) - probe);
  }
  const matches = [...offsets].map((offset) => asUtc - offset)
    .filter((candidate) => wallClock(candidate, SCHEDULE_ZONE) === target);
  return matches.length === 1 ? matches[0]! : null;
}

export interface Interval {
  start: number;
  end: number;
}

export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

export function easternDay(date: string): Interval {
  const start = easternInstant(date, "00:00");
  const end = easternInstant(shiftCalendarDate(date, 1), "00:00");
  if (start === null || end === null) throw new RangeError("Invalid Eastern date boundary");
  return { start, end };
}

export function easternShift(date: string, startTime: string, endTime: string): Interval | null {
  if (!calendarDate(date) || startTime === endTime) return null;
  const start = easternInstant(date, startTime);
  const end = easternInstant(endTime < startTime ? shiftCalendarDate(date, 1) : date, endTime);
  if (start === null || end === null || end - start < 60_000 || end - start > 86_400_000) return null;
  return { start, end };
}

const easternTime = new Intl.DateTimeFormat("en-US", {
  timeZone: SCHEDULE_ZONE,
  hour: "numeric",
  minute: "2-digit",
});

export function easternTimeLabel(instant: number): string {
  return easternTime.format(instant);
}
