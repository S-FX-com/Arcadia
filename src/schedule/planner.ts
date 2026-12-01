import type { ScheduleItem, ShiftLite, TimeOffLite } from "../integrations/graph";
import { graphInstant, overlaps, type Interval } from "../lib/timezone";

export interface ShiftCandidate extends Interval {
  ruleId: string;
  date: string;
  userId: string;
  groupId: string;
}

export type EligibilityIssue = "inactive_employee" | "inactive_group" | "not_group_member";
type Disposition = "create" | "past" | "unconfirmed" | "recorded" | "confirmed_leave" | "published_match" | "conflict" | EligibilityIssue;

function versionInterval(version: ScheduleItem): Interval {
  return { start: graphInstant(version.startDateTime), end: graphInstant(version.endDateTime) };
}

function indexByUser<T>(rows: readonly T[], userOf: (row: T) => string | undefined): Map<string, T[]> {
  const result = new Map<string, T[]>();
  for (const row of rows) {
    const user = userOf(row);
    if (!user) continue;
    let group = result.get(user);
    if (!group) {
      group = [];
      result.set(user, group);
    }
    group.push(row);
  }
  return result;
}

export function occurrenceKey(ruleId: string, date: string): string {
  return JSON.stringify([ruleId, date]);
}

/** Classifies creates using one snapshot. Matching native shifts suppress
 * creation without transferring ownership to Arcadia. */
export function planShifts(
  candidates: readonly ShiftCandidate[],
  snapshot: {
    shifts: readonly ShiftLite[];
    timeOff: readonly TimeOffLite[];
    recorded: ReadonlySet<string>;
    unconfirmed?: ReadonlySet<string>;
    eligibility?: ReadonlyMap<string, EligibilityIssue>;
  },
  now: number
): Array<{ candidate: ShiftCandidate; disposition: Disposition }> {
  const existing = indexByUser(snapshot.shifts.map((shift) => ({
    shift,
    shared: shift.sharedShift && versionInterval(shift.sharedShift),
    draft: shift.draftShift && versionInterval(shift.draftShift),
  })), ({ shift }) => shift.userId);
  const confirmed = indexByUser(snapshot.timeOff.flatMap((leave) => leave.sharedTimeOff
    ? [{ userId: leave.userId, interval: versionInterval(leave.sharedTimeOff) }]
    : []), (leave) => leave.userId);
  const conflicts = new Set<ShiftCandidate>();
  const eligible = candidates.filter((candidate) => !snapshot.eligibility?.has(candidate.ruleId));
  for (const rows of indexByUser(eligible, (candidate) => candidate.userId).values()) {
    rows.sort((a, b) => a.start - b.start || a.end - b.end);
    let previousEnd = -Infinity;
    for (const [index, candidate] of rows.entries()) {
      if (previousEnd > candidate.start || (rows[index + 1]?.start ?? Infinity) < candidate.end) {
        conflicts.add(candidate);
      }
      previousEnd = Math.max(previousEnd, candidate.end);
    }
  }

  return candidates.map((candidate) => {
    let disposition: Disposition = "create";
    const eligibilityIssue = snapshot.eligibility?.get(candidate.ruleId);
    const key = occurrenceKey(candidate.ruleId, candidate.date);
    if (candidate.start <= now) disposition = "past";
    else if (eligibilityIssue) disposition = eligibilityIssue;
    else if (snapshot.unconfirmed?.has(key)) disposition = "unconfirmed";
    else if (snapshot.recorded.has(key)) disposition = "recorded";
    else if (conflicts.has(candidate)) disposition = "conflict";
    else if (confirmed.get(candidate.userId)?.some((leave) => overlaps(candidate, leave.interval))) {
      disposition = "confirmed_leave";
    } else {
      let publishedMatch = false;
      let conflictingShift = false;
      for (const { shift, shared, draft } of existing.get(candidate.userId) ?? []) {
        const exact = Boolean(shared && shared.start === candidate.start && shared.end === candidate.end &&
          shift.schedulingGroupId === candidate.groupId && !shift.isStagedForDeletion);
        // A draft differing from the exact shared version needs review too.
        const differentDraft = draft && overlaps(candidate, draft) &&
          (!exact || draft.start !== shared?.start || draft.end !== shared?.end);
        if ((!exact && shared && overlaps(candidate, shared)) || differentDraft) conflictingShift = true;
        if (exact) {
          if (publishedMatch) conflictingShift = true;
          publishedMatch = true;
        }
      }
      if (conflictingShift) disposition = "conflict";
      else if (publishedMatch) disposition = "published_match";
    }
    return { candidate, disposition };
  });
}
