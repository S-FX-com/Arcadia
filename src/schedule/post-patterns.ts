// Post shift instances for every enabled pattern, out to the configured
// horizon, skipping dates that overlap confirmed time off and dates that
// already have a row (posted or deleted). Delete is not this job.

import { appendAudit } from "../lib/audit";
import { createShift, getShift, graphAvailable, GraphError, listSchedulingGroups, listShifts, listTimesOff } from "../integrations/graph";
import {
  clampHorizonWeeks,
  DEFAULT_HORIZON_WEEKS,
  horizonDates,
  shiftInterval,
} from "../lib/shift-pattern";
import { graphInstant } from "../lib/timezone";
import { occurrenceKey, planShifts, type EligibilityIssue, type ShiftCandidate } from "./planner";

interface PatternRow {
  id: string;
  user_id: string;
  weekdays: string;
  start_time: string;
  end_time: string;
  scheduling_group_id: string;
  label: string | null;
  enabled_by: string;
  active_member: number;
}

export interface PatternPostResult {
  posted: number;
  skippedTimeOff: number;
  detail: string;
}

/** The Team that hosts the schedule: config('schedule.team_id'), set on the Schedule page. */
export async function scheduleTeamId(env: Env): Promise<string | undefined> {
  const row = await env.DB.prepare(`SELECT value FROM config WHERE key = 'schedule.team_id'`).first<{
    value: string;
  }>();
  return row?.value || undefined;
}

async function horizonWeeks(env: Env): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT value FROM config WHERE key = 'schedule.pattern_horizon_weeks'`
  ).first<{ value: string }>();
  return clampHorizonWeeks(row ? Number(row.value) : DEFAULT_HORIZON_WEEKS);
}

export async function previewShiftPatterns(env: Env, now = new Date()) {
  const failure = (detail: string) => ({ ready: false as const, detail });
  const teamId = await scheduleTeamId(env);
  if (!teamId || !graphAvailable(env)) {
    const detail = !graphAvailable(env)
      ? "Graph credentials are not configured. No shifts were posted."
      : "No Shifts team is configured. No shifts were posted.";
    return failure(detail);
  }

  const patterns = (
    await env.DB.prepare(
      `SELECT r.id, r.user_id, r.weekdays, r.start_time, r.end_time, r.scheduling_group_id, r.label, r.enabled_by,
              CASE WHEN p.aad_id IS NULL THEN 0 ELSE 1 END AS active_member
         FROM shift_patterns r
         LEFT JOIN directory_profiles p ON p.aad_id = r.user_id AND p.account_enabled = 1 AND p.user_type = 'Member'
          AND NOT EXISTS (SELECT 1 FROM directory_ignored i WHERE i.aad_id = p.aad_id)
        WHERE r.enabled = 1 AND r.team_id = ?1`
    )
      .bind(teamId)
      .all<PatternRow>()
  ).results;
  if (patterns.length === 0) {
    return failure("No enabled pattern on this team.");
  }

  const weeks = await horizonWeeks(env);
  const history = await (
    env.DB.prepare(
      `SELECT p.pattern_id, p.shift_date, p.graph_shift_id, p.deleted_at FROM shift_pattern_posts p
         JOIN shift_patterns r ON r.id = p.pattern_id
        WHERE r.team_id = ?1 AND r.enabled = 1 AND p.shift_date >= ?2`
    ).bind(teamId, now.toISOString().slice(0, 10)).all<{ pattern_id: string; shift_date: string; graph_shift_id: string | null; deleted_at: string | null }>()
  );
  const recorded = new Set(history.results.map((row) => occurrenceKey(row.pattern_id, row.shift_date)));
  const unconfirmed = new Set(history.results.filter((row) => !row.graph_shift_id && !row.deleted_at)
    .map((row) => occurrenceKey(row.pattern_id, row.shift_date)));
  const candidates: ShiftCandidate[] = [];
  for (const pattern of patterns) {
    let weekdays: unknown;
    try {
      weekdays = JSON.parse(pattern.weekdays);
    } catch {
      continue;
    }
    if (!Array.isArray(weekdays)) continue;
    for (const date of horizonDates(now, weeks, weekdays)) {
      const interval = shiftInterval(date, pattern.start_time, pattern.end_time);
      if (!interval) continue;
      candidates.push({
        ruleId: pattern.id, date, userId: pattern.user_id, groupId: pattern.scheduling_group_id,
        start: +interval.start, end: +interval.end,
      });
    }
  }

  try {
    const [shifts, timeOff, groups] = await Promise.all([
      listShifts(env, teamId), listTimesOff(env, teamId), listSchedulingGroups(env, teamId),
    ]);
    const byGroupId = new Map(groups.map((group) => [group.id, {
      active: group.isActive === true,
      members: new Set(group.userIds),
    }]));
    const eligibility = new Map<string, EligibilityIssue>();
    for (const pattern of patterns) {
      const group = byGroupId.get(pattern.scheduling_group_id);
      if (pattern.active_member !== 1) eligibility.set(pattern.id, "inactive_employee");
      else if (!group?.active) eligibility.set(pattern.id, "inactive_group");
      else if (!group.members.has(pattern.user_id)) eligibility.set(pattern.id, "not_group_member");
    }
    return {
      ready: true as const, teamId, weeks, patterns,
      plan: planShifts(candidates, { shifts, timeOff, recorded, unconfirmed, eligibility }, +now),
    };
  } catch {
    return failure("The live Shifts snapshot could not be read. No shifts were posted.");
  }
}

export async function postShiftPatterns(env: Env, actor: string): Promise<PatternPostResult> {
  const preview = await previewShiftPatterns(env);
  if (!preview.ready) {
    await appendAudit(env.DB, { actor, action: "shift_patterns_skipped", detail: preview.detail });
    return { posted: 0, skippedTimeOff: 0, detail: preview.detail };
  }

  const { teamId, weeks, patterns, plan } = preview;
  const byId = new Map(patterns.map((pattern) => [pattern.id, pattern]));
  let posted = 0;
  let skippedTimeOff = 0;
  let conflicts = 0;
  let matched = 0;
  let ineligible = 0;
  let uncertain = 0;
  let rejected = 0;
  for (const row of plan) {
    if (row.disposition === "confirmed_leave") skippedTimeOff++;
    if (row.disposition === "conflict") conflicts++;
    if (row.disposition === "published_match") matched++;
    if (row.disposition === "unconfirmed") uncertain++;
    if (row.disposition === "inactive_employee" || row.disposition === "inactive_group" ||
        row.disposition === "not_group_member") ineligible++;
  }
  for (const { candidate, disposition } of plan) {
    if (disposition !== "create" || candidate.start <= Date.now()) continue;
    const pattern = byId.get(candidate.ruleId)!;
    const claimId = crypto.randomUUID();
    // Reserve before the remote POST. A crash or unknown outcome leaves the
    // occurrence blocked for review. This also protects manual/cron races
    // for the same legacy pattern and date.
    const claim = await env.DB.prepare(
      `INSERT INTO shift_pattern_posts (id, pattern_id, shift_date, posted_by)
       SELECT ?1, id, ?2, ?3 FROM shift_patterns
        WHERE id = ?4 AND team_id = ?5 AND enabled = 1
          AND EXISTS (SELECT 1 FROM config WHERE key = 'schedule.team_id' AND value = ?5)
       ON CONFLICT(pattern_id, shift_date) DO NOTHING`
    ).bind(claimId, candidate.date, actor, pattern.id, teamId).run();
    if (claim.meta.changes !== 1) continue;

    let graphId: string | undefined;
    try {
      const created = await createShift(
        env,
        teamId,
        {
          userId: candidate.userId,
          schedulingGroupId: candidate.groupId,
          startDateTime: new Date(candidate.start).toISOString(),
          endDateTime: new Date(candidate.end).toISOString(),
          ...(pattern.label ? { displayName: pattern.label } : {}),
        },
        actor,
        `pattern ${pattern.id}, enabled by ${pattern.enabled_by}`
      );
      graphId = created.graphId;
    } catch (error) {
      if (error instanceof GraphError && [400, 401, 403, 404, 422, 429].includes(error.status)) {
        await env.DB.prepare(`DELETE FROM shift_pattern_posts WHERE id = ?1 AND graph_shift_id IS NULL`)
          .bind(claimId).run();
        rejected++;
        if (error.status === 400 || error.status === 422) continue;
        break;
      }
    }

    try {
      if (!graphId) throw new Error("Unconfirmed shift ID");
      const observed = await getShift(env, teamId, graphId);
      const shared = observed.sharedShift;
      if (observed.id !== graphId || !shared || observed.userId !== candidate.userId ||
          observed.schedulingGroupId !== candidate.groupId || observed.isStagedForDeletion ||
          graphInstant(shared.startDateTime) !== candidate.start || graphInstant(shared.endDateTime) !== candidate.end) {
        throw new Error("Unconfirmed published shift");
      }
      const saved = await env.DB.prepare(
        `UPDATE shift_pattern_posts SET graph_shift_id = ?1 WHERE id = ?2 AND graph_shift_id IS NULL`
      ).bind(graphId, claimId).run();
      if (saved.meta.changes !== 1) throw new Error("Shift reservation lost");
      posted++;
    } catch {
      uncertain++;
      break;
    }
  }
  const detail = `Verified ${posted} published. Skipped ${skippedTimeOff} for confirmed time off. ${matched} already published, ${conflicts} conflicts, ${ineligible} roster or group issues, ${rejected} rejected, ${uncertain} unconfirmed. Horizon ${weeks} weeks.`;
  await appendAudit(env.DB, { actor, action: "shift_patterns_posted", detail });
  return { posted, skippedTimeOff, detail };
}
