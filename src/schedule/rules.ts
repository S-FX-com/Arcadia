import { calendarDate, easternShift, localDate, shiftCalendarDate } from "../lib/timezone";
import type { ShiftCandidate } from "./planner";

export interface RuleInput {
  employee: string;
  group: string;
  weekdays: number;
  start: string;
  end: string;
  from: string;
  through: string | null;
  enabled: boolean;
}

export interface ScheduleRule extends RuleInput {
  id: string;
  revision: number;
}

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const fields = `id, revision, employee_id AS employee, group_id AS "group", weekdays,
  start_time AS start, end_time AS end, applies_on AS "from", ends_on AS through, enabled`;

export async function listRuleVersions(db: D1Database, team: string): Promise<ScheduleRule[]> {
  const { results } = await db.prepare(`
    SELECT ${fields} FROM schedule_rule_versions WHERE team_id = ? ORDER BY id, revision DESC
  `).bind(team).all<Omit<ScheduleRule, "enabled"> & { enabled: number }>();
  return results.map((row) => ({ ...row, enabled: row.enabled === 1 }));
}

export function parseRule(form: FormData, today: string): RuleInput {
  const value = (key: string) => String(form.get(key) ?? "").trim();
  const employee = value("employee");
  const group = value("group");
  const from = value("from");
  const oneOff = value("oneOff") === "1";
  const through = oneOff ? from : value("through") || null;
  const start = value("start");
  const end = value("end");
  const days = form.getAll("weekday").map(String);
  if (!employee || !group || employee.length > 128 || group.length > 128) {
    throw new Error("Select an employee and supply a scheduling group ID.");
  }
  if (!calendarDate(from) || from < today || (through && (!calendarDate(through) || through < from))) {
    throw new Error("Enter an effective date of today or later and a valid optional final date.");
  }
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(end) || start === end) {
    throw new Error("Enter distinct start and end times in 24-hour format.");
  }
  if (!oneOff && (days.length === 0 || days.some((day) => !/^[0-6]$/.test(day)))) {
    throw new Error("Select at least one weekday.");
  }
  if (oneOff && !easternShift(from, start, end)) throw new Error("The one-off shift has an invalid Eastern interval.");
  const weekdays = oneOff ? 1 << calendarDate(from)!.getUTCDay() : days.reduce((mask, day) => mask | (1 << Number(day)), 0);
  return { employee, group, from, through, start, end, weekdays, enabled: value("enabled") === "1" };
}

/** Compare-and-append with the current revision. Audit fires only on success. */
export async function saveRule(
  db: D1Database, team: string, rule: ScheduleRule, actor: string
): Promise<boolean> {
  const result = await db.prepare(`
    INSERT INTO schedule_rule_versions (
      id, revision, team_id, employee_id, group_id, weekdays, start_time, end_time,
      applies_on, ends_on, enabled, actor
    )
    SELECT ?1, ?2 + 1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12
    WHERE COALESCE((SELECT MAX(revision) FROM schedule_rule_versions
                    WHERE id = ?1 AND team_id = ?3), 0) = ?2
      AND EXISTS (SELECT 1 FROM config WHERE key = 'schedule.team_id' AND value = ?3)
      AND (?11 = 0 OR EXISTS (
        SELECT 1 FROM directory_profiles p WHERE p.aad_id = ?4 AND p.account_enabled = 1
          AND p.user_type = 'Member'
          AND NOT EXISTS (SELECT 1 FROM directory_ignored i WHERE i.aad_id = p.aad_id)
      ))
    ON CONFLICT(id, revision) DO NOTHING
  `).bind(rule.id, rule.revision, team, rule.employee, rule.group, rule.weekdays, rule.start, rule.end,
    rule.from, rule.through, Number(rule.enabled), actor).run();
  return result.meta.changes > 0;
}

export function upcomingRuleOccurrences(versions: readonly ScheduleRule[], now: Date) {
  const byId = new Map<string, ScheduleRule[]>();
  for (const rule of versions) {
    const history = byId.get(rule.id) ?? [];
    history.push(rule);
    byId.set(rule.id, history);
  }
  for (const history of byId.values()) history.sort((a, b) => b.revision - a.revision);

  const candidates: ShiftCandidate[] = [];
  const issues: Array<{ ruleId: string; date: string }> = [];
  const today = localDate(now);
  for (let offset = -1; offset < 42; offset++) {
    const date = shiftCalendarDate(today, offset);
    const weekday = calendarDate(date)!.getUTCDay();
    for (const [ruleId, history] of byId) {
      const rule = history.find((row) => row.from <= date);
      if (!rule?.enabled || (rule.through && date > rule.through) || !(rule.weekdays & (1 << weekday))) continue;
      const interval = easternShift(date, rule.start, rule.end);
      if (!interval) {
        if (offset >= 0) issues.push({ ruleId, date });
      } else if (interval.end > +now) {
        candidates.push({ ruleId, date, userId: rule.employee, groupId: rule.group, ...interval });
      }
    }
  }
  return { candidates, issues };
}
