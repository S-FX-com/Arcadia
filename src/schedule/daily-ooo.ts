import type { TimeOffLite } from "../integrations/graph";
import { groupPublishedByDay } from "../lib/schedule";
import { calendarDate, easternDay, type Interval } from "../lib/timezone";

interface Absence {
  userId: string;
  name: string;
  intervals: Interval[];
  allDay: boolean;
}

/** A summary for an explicit local date, built from published intervals only.
 * The caller can show unresolved rows in the UI and block outbound delivery. */
export function buildDailySummary(
  timeOff: readonly TimeOffLite[],
  names: ReadonlyMap<string, string>,
  date: string
): { absences: Absence[]; unresolved: number } {
  const day = calendarDate(date);
  if (!day) throw new RangeError("Invalid summary date");
  const bounds = easternDay(date);
  const grouped = groupPublishedByDay(timeOff, { start: day, end: day }, (item) => item.sharedTimeOff);
  const people = new Map<string, Absence>();
  for (const { item, interval } of grouped.get(date) ?? []) {
    if (!item.userId) throw new Error("Confirmed leave without a staff ID");
    let person = people.get(item.userId);
    if (!person) {
      person = { userId: item.userId, name: names.get(item.userId) ?? "", intervals: [], allDay: false };
      people.set(item.userId, person);
    }
    const last = person.intervals.at(-1);
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
    else person.intervals.push(interval);
  }

  const absences = [...people.values()];
  for (const person of absences) {
    const first = person.intervals[0];
    person.allDay = first?.start === bounds.start && first.end === bounds.end;
  }
  absences.sort((a, b) => a.name.localeCompare(b.name, "en-US") || a.userId.localeCompare(b.userId, "en-US"));
  return { absences, unresolved: absences.filter((person) => !person.name).length };
}
