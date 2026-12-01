// Calendar shaping for the Schedule surface (Teams Shifts). Pure date math and
// grouping, free of Cloudflare imports so every rule here is directly
// testable: a calendar that puts a shift on the wrong day is worse than no
// calendar, because it looks authoritative.
//
// UTC-midnight Date objects are calendar labels for navigation. Eastern
// midnight is resolved separately when comparing to Graph instants.

import { calendarDate, easternDay, easternTimeLabel, graphInstant, overlaps, type Interval } from "./timezone";

export type CalendarView = "week" | "month";

export interface DateRange {
  start: Date;
  end: Date;
}

function utcDate(y: number, m: number, d: number): Date {
  return new Date(Date.UTC(y, m, d));
}

/** YYYY-MM-DD, UTC. The one param format every Schedule route uses. */
export function formatDateParam(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Parses a real calendar date, represented as a UTC-midnight label. */
export function parseDateParam(value: string | null | undefined, fallback: Date): Date {
  return (value ? calendarDate(value) : null) ?? fallback;
}

/** Monday–Sunday, the week containing `date`. */
export function weekRange(date: Date): DateRange {
  const day = date.getUTCDay(); // 0 = Sunday
  const mondayOffset = day === 0 ? -6 : 1 - day;
  const start = utcDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + mondayOffset);
  const end = utcDate(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + 6);
  return { start, end };
}

/** The full calendar month containing `date`. */
export function monthRange(date: Date): DateRange {
  const start = utcDate(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const end = utcDate(date.getUTCFullYear(), date.getUTCMonth() + 1, 0);
  return { start, end };
}

export function rangeFor(view: CalendarView, date: Date): DateRange {
  return view === "month" ? monthRange(date) : weekRange(date);
}

/** One step forward or back, sized to the view — a week for week view, a full month for month view. */
export function shiftPeriod(view: CalendarView, date: Date, direction: 1 | -1): Date {
  return view === "month"
    ? utcDate(date.getUTCFullYear(), date.getUTCMonth() + direction, 1)
    : utcDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 7 * direction);
}

/** Every calendar day in the range, inclusive, for laying out a grid. */
export function daysInRange(range: DateRange): Date[] {
  const days: Date[] = [];
  let cursor = range.start;
  while (cursor.getTime() <= range.end.getTime()) {
    days.push(cursor);
    cursor = utcDate(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate() + 1);
  }
  return days;
}

/** Clip published records to each Eastern day they intersect. */
export function groupPublishedByDay<T>(
  items: readonly T[],
  range: DateRange,
  published: (item: T) => { startDateTime: string; endDateTime: string } | undefined
): Map<string, Array<{ item: T; interval: Interval; allDay: boolean }>> {
  const intervals = items.flatMap((item) => {
    const version = published(item);
    if (!version) return [];
    const start = graphInstant(version.startDateTime);
    const end = graphInstant(version.endDateTime);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
      throw new Error("Invalid published schedule interval");
    }
    return [{ item, start, end }];
  }).sort((a, b) => a.start - b.start);
  const groups = new Map<string, Array<{ item: T; interval: Interval; allDay: boolean }>>();
  for (const day of daysInRange(range)) {
    const key = formatDateParam(day);
    const bounds = easternDay(key);
    groups.set(key, intervals.filter((interval) => overlaps(interval, bounds)).map(({ item, start, end }) => ({
      item,
      interval: { start: Math.max(bounds.start, start), end: Math.min(bounds.end, end) },
      allDay: start <= bounds.start && end >= bounds.end,
    })));
  }
  return groups;
}

export function easternRangeLabel(interval: Interval, day: Interval): string {
  const start = easternTimeLabel(interval.start);
  const end = interval.end === day.end ? "midnight" : easternTimeLabel(interval.end);
  return `${start}–${end}`;
}

/** Calendar days spanned by a filing receipt, including both date labels. */
export function daySpan(startDate: string, endDate: string): number {
  const start = parseDateParam(startDate, new Date(NaN));
  const end = parseDateParam(endDate, new Date(NaN));
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 0;
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1);
}

/** Short, human day label — "Mon 9/1" — the grid header format. */
export function dayLabel(date: Date): string {
  const weekday = date.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  return `${weekday} ${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
}
