// Shift patterns. An admin_users holder turns one on. The job posts a
// rolling horizon of real shift instances and skips confirmed time off.
// Delete of a posted shift is its own action. Time off is not approved here.
// Phase 7 rebuilds or removes this page.

import type { JSX } from "preact";
import { deleteShift, getShift, graphAvailable, listSchedulingGroups } from "../integrations/graph";
import { appendAudit } from "../lib/audit";
import { notIgnoredSql } from "../lib/directory-ignore";
import { parseWeekdays, shiftInterval, weekdayLabels } from "../lib/shift-pattern";
import { graphInstant } from "../lib/timezone";
import { postShiftPatterns, previewShiftPatterns, scheduleTeamId } from "../schedule/post-patterns";
import { can, type UserRecord } from "../lib/rbac";
import { html, Pill, rejectCrossOrigin, Shell } from "./shell";

interface PatternRow {
  id: string;
  user_id: string;
  weekdays: string;
  start_time: string;
  end_time: string;
  scheduling_group_id: string;
  label: string | null;
  enabled: number;
  enabled_by: string;
  stopped_by: string | null;
}

interface PostRow {
  id: string;
  pattern_id: string;
  shift_date: string;
  graph_shift_id: string | null;
  deleted_at: string | null;
}

const WEEKDAYS = [
  { value: "1", label: "Mon" },
  { value: "2", label: "Tue" },
  { value: "3", label: "Wed" },
  { value: "4", label: "Thu" },
  { value: "5", label: "Fri" },
  { value: "6", label: "Sat" },
  { value: "0", label: "Sun" },
];

interface PersonOption {
  aad_id: string;
  display_name: string | null;
  mail: string | null;
}

interface GroupOption {
  id: string;
  displayName?: string;
}

export function PatternSection(props: {
  configured: boolean;
  patterns: PatternRow[];
  posts: PostRow[];
  people: PersonOption[];
  groups: GroupOption[];
}): JSX.Element {
  const { configured, patterns, posts, people, groups } = props;
  const names = new Map(people.map((person) => [person.aad_id, person.display_name]));
  const groupNames = new Map(groups.map((group) => [group.id, group.displayName]));
  const nameOf = (id: string) => names.get(id) ?? id;
  return (
    <section id="patterns">
      <h2>Shift pattern</h2>
      {configured ? <p><a href="/agency/schedule/patterns?preview=1">Preview enabled patterns</a></p> : null}
      {patterns.length === 0 ? (
        <p class="empty">No pattern yet. Apply one to post the next eight weeks.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Person</th>
              <th>When</th>
              <th>Group</th>
              <th>State</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {patterns.map((pattern) => (
              <tr>
                <td>
                  {nameOf(pattern.user_id)}
                  {pattern.label ? (
                    <>
                      <br />
                      <small class="muted">{pattern.label}</small>
                    </>
                  ) : null}
                </td>
                <td>
                  {weekdayLabels(pattern.weekdays)} · {pattern.start_time}–{pattern.end_time} UTC
                </td>
                <td>
                  <small class="muted">{groupNames.get(pattern.scheduling_group_id) ?? pattern.scheduling_group_id}</small>
                </td>
                <td>{pattern.enabled ? `on, by ${pattern.enabled_by}` : `stopped by ${pattern.stopped_by ?? "—"}`}</td>
                <td>
                  {pattern.enabled ? (
                    <form method="post" action="/agency/schedule/patterns/stop">
                      <input type="hidden" name="patternId" value={pattern.id} />
                      <button type="submit">Stop</button>
                    </form>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h3>Apply a pattern</h3>
      <form method="post" action="/agency/schedule/patterns">
        <p>
          {people.length > 0 ? (
            <select name="userId" required>
              {people.map((person) => (
                <option value={person.aad_id}>{person.display_name ?? person.mail ?? person.aad_id}</option>
              ))}
            </select>
          ) : (
            <input type="text" name="userId" placeholder="directory user id" required size={40} />
          )}{" "}
          {groups.length > 0 ? (
            <select name="schedulingGroupId" required>
              {groups.map((group) => (
                <option value={group.id}>{group.displayName ?? group.id}</option>
              ))}
            </select>
          ) : (
            <input type="text" name="schedulingGroupId" placeholder="scheduling group" required size={28} />
          )}
        </p>
        <p>
          {WEEKDAYS.map((day) => (
            <label>
              <input type="checkbox" name="weekday" value={day.value} /> {day.label}{" "}
            </label>
          ))}
        </p>
        <p>
          <label>Start (UTC) <input type="time" name="start" required /></label>{" "}
          <label>End (UTC) <input type="time" name="end" required /></label>{" "}
          <input type="text" name="label" placeholder="label" />{" "}
          <button type="submit" class="primary" disabled={!configured}>
            Apply
          </button>
        </p>
        <p>
          <small class="muted">
            Apply posts eight weeks of shifts and skips confirmed time off. Approval of time off stays in Shifts.
          </small>
        </p>
      </form>
      {posts.length > 0 ? (
        <>
          <h3>Posted shifts</h3>
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Graph id</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {posts.map((post) => (
                <tr>
                  <td>{post.shift_date}</td>
                  <td>
                    <small class="muted">{post.deleted_at ? `deleted ${post.deleted_at}` : (post.graph_shift_id ?? "Publication unconfirmed")}</small>
                  </td>
                  <td>
                    {!post.deleted_at && post.graph_shift_id ? (
                      <form method="post" action="/agency/schedule/patterns/delete">
                        <input type="hidden" name="postId" value={post.id} />
                        <button class="reject" type="submit">
                          Delete shift
                        </button>
                      </form>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </section>
  );
}

function PatternsPage(props: {
  user: UserRecord;
  configured: boolean;
  graphOk: boolean;
  patterns: PatternRow[];
  posts: PostRow[];
  people: PersonOption[];
  groups: GroupOption[];
  notice?: string;
  preview?: Awaited<ReturnType<typeof previewShiftPatterns>>;
}): JSX.Element {
  const { user, configured, graphOk, patterns, posts, people, groups, notice } = props;
  return (
    <Shell
      title="Arcadia — shift patterns"
      heading="Shift patterns"
      user={user}
      current="schedule"
      lede="A pattern posts real shifts for eight weeks and skips any date that overlaps confirmed time off. Stopping it stops new posts. A shift already posted stays until you delete that shift."
      status={
        !graphOk ? (
          <Pill tone="warn">Graph · not connected</Pill>
        ) : !configured ? (
          <Pill tone="warn">Shifts team · not configured</Pill>
        ) : (
          <Pill tone="ok">Pattern record</Pill>
        )
      }
    >
      <p class="jump">
        <a href="/agency/schedule">Back to the calendar</a>
      </p>
      {notice ? <p class="banner">{notice}</p> : null}
      {!configured ? <p>schedule.team_id is not set.</p> : null}
      {props.preview ? <PatternPreview preview={props.preview} people={people} /> : null}
      <PatternSection configured={configured} patterns={patterns} posts={posts} people={people} groups={groups} />
    </Shell>
  );
}

const dispositionLabel = {
  create: "Would create",
  past: "Already started",
  recorded: "Recorded or suppressed",
  unconfirmed: "Publication unconfirmed · review in Shifts",
  confirmed_leave: "Confirmed leave",
  published_match: "Matching published shift",
  conflict: "Schedule conflict",
  inactive_employee: "Employee missing or inactive in directory",
  inactive_group: "Scheduling group missing or inactive",
  not_group_member: "Employee is not a confirmed group member",
};

function PatternPreview({ preview, people }: {
  preview: Awaited<ReturnType<typeof previewShiftPatterns>>;
  people: PersonOption[];
}) {
  if (!preview.ready) return <p class="banner warn">{preview.detail}</p>;
  const names = new Map(people.map((person) => [person.aad_id, person.display_name]));
  const upcoming = preview.plan.filter((row) => row.disposition !== "past");
  upcoming.sort((a, b) => a.candidate.start - b.candidate.start);
  const counts = upcoming.reduce<Record<string, number>>((total, row) => {
    total[row.disposition] = (total[row.disposition] ?? 0) + 1;
    return total;
  }, {});
  return (
    <section class="card">
      <h2>Pattern preview</h2>
      <p>{preview.weeks}-week UTC horizon. Showing {Math.min(100, upcoming.length)} of {upcoming.length} upcoming occurrences.</p>
      {Object.entries(dispositionLabel).filter(([status]) => counts[status]).map(([status, label]) => (
        <p key={status}>{label} · {counts[status]}</p>
      ))}
      {upcoming.length ? (
        <table>
          <thead><tr><th>Employee</th><th>Starts (UTC)</th><th>Outcome</th></tr></thead>
          <tbody>{upcoming.slice(0, 100).map(({ candidate, disposition }) => (
            <tr key={`${candidate.ruleId}/${candidate.date}`}>
              <td>{names.get(candidate.userId) ?? "Unresolved staff member"}</td>
              <td>{new Date(candidate.start).toISOString().slice(0, 16).replace("T", " ")}</td>
              <td>{dispositionLabel[disposition]}</td>
            </tr>
          ))}</tbody>
        </table>
      ) : null}
    </section>
  );
}

async function load(env: Env): Promise<{ patterns: PatternRow[]; posts: PostRow[] }> {
  const patterns = (
    await env.DB.prepare(
      `SELECT id, user_id, weekdays, start_time, end_time, scheduling_group_id, label, enabled, enabled_by, stopped_by
         FROM shift_patterns ORDER BY enabled DESC, enabled_at DESC`
    ).all<PatternRow>()
  ).results;
  const posts = (
    await env.DB.prepare(
      `SELECT id, pattern_id, shift_date, graph_shift_id, deleted_at
         FROM shift_pattern_posts ORDER BY shift_date DESC LIMIT 80`
    ).all<PostRow>()
  ).results;
  return { patterns, posts };
}

export async function loadPatternContext(env: Env): Promise<{
  patterns: PatternRow[];
  posts: PostRow[];
  people: PersonOption[];
  groups: GroupOption[];
}> {
  const data = await load(env);
  const people = (
    await env.DB.prepare(
      `SELECT aad_id, display_name, mail FROM directory_profiles
        WHERE account_enabled = 1 AND user_type = 'Member'
          AND ${notIgnoredSql("directory_profiles.aad_id")}
        ORDER BY display_name, mail`
    ).all<PersonOption>()
  ).results;
  let groups: GroupOption[] = [];
  const teamId = await scheduleTeamId(env);
  if (teamId && graphAvailable(env)) {
    try {
      groups = (await listSchedulingGroups(env, teamId)).filter((group) => group.isActive === true);
    } catch (err) {
      console.error("scheduling groups", err);
    }
  }
  return { ...data, people, groups };
}

async function page(env: Env, user: UserRecord, notice?: string, showPreview = false): Promise<Response> {
  const teamId = await scheduleTeamId(env);
  const data = await loadPatternContext(env);
  const preview = showPreview ? await previewShiftPatterns(env) : undefined;
  return html(
    <PatternsPage
      user={user}
      configured={Boolean(teamId)}
      graphOk={graphAvailable(env)}
      patterns={data.patterns}
      posts={data.posts}
      people={data.people}
      groups={data.groups}
      {...(notice ? { notice } : {})}
      {...(preview ? { preview } : {})}
    />
  );
}

function deny(user: UserRecord): Response | undefined {
  if (can(user, "admin_users")) return undefined;
  return new Response("Forbidden: shift patterns need the admin_users capability.", { status: 403 });
}

const PATTERN_PATHS = new Set([
  "/agency/schedule/patterns",
  "/agency/schedule/patterns/stop",
  "/agency/schedule/patterns/delete",
  "/agency/schedule/patterns/run",
]);

export async function handlePatternRoutes(
  request: Request,
  env: Env,
  user: UserRecord
): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== "/agency/schedule/patterns" && !path.startsWith("/agency/schedule/patterns/")) return undefined;
  if (!PATTERN_PATHS.has(path)) return new Response("not found", { status: 404 });
  const denied = deny(user);
  if (denied) return denied;

  if (request.method === "GET" && path === "/agency/schedule/patterns") {
    return await page(env, user, undefined, url.searchParams.get("preview") === "1");
  }
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  const crossOrigin = rejectCrossOrigin(request);
  if (crossOrigin) return crossOrigin;
  const form = await request.formData();
  const teamId = await scheduleTeamId(env);

  if (path === "/agency/schedule/patterns") {
    if (!teamId) return new Response("No Shifts team is configured.", { status: 400 });
    const userId = String(form.get("userId") ?? "").trim();
    const schedulingGroupId = String(form.get("schedulingGroupId") ?? "").trim();
    const start = String(form.get("start") ?? "").trim();
    const end = String(form.get("end") ?? "").trim();
    const label = String(form.get("label") ?? "").trim();
    const weekdays = parseWeekdays(form.getAll("weekday").map(String));
    if (!userId || !schedulingGroupId) return new Response("user and scheduling group are required", { status: 400 });
    if (weekdays.length === 0) return new Response("pick at least one weekday", { status: 400 });
    if (!shiftInterval("2026-01-01", start, end)) {
      return new Response("start and end are times, and they cannot be equal", { status: 400 });
    }
    const id = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO shift_patterns
         (id, team_id, user_id, weekdays, start_time, end_time, scheduling_group_id, label, enabled_by)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`
    )
      .bind(id, teamId, userId, JSON.stringify(weekdays), start, end, schedulingGroupId, label || null, user.email)
      .run();
    await appendAudit(env.DB, {
      actor: user.email,
      action: "shift_pattern_enabled",
      subject: id,
      detail: `${userId} ${weekdays.join(",")} ${start}-${end}`,
    });
    const posted = await postShiftPatterns(env, user.email);
    return await page(env, user, `Pattern applied. ${posted.detail}`);
  }

  if (path === "/agency/schedule/patterns/stop") {
    const patternId = String(form.get("patternId") ?? "");
    await env.DB.prepare(
      `UPDATE shift_patterns SET enabled = 0, stopped_by = ?2, stopped_at = datetime('now') WHERE id = ?1 AND enabled = 1`
    )
      .bind(patternId, user.email)
      .run();
    await appendAudit(env.DB, {
      actor: user.email,
      action: "shift_pattern_stopped",
      subject: patternId,
      detail: "New posts stop. Posted shifts stay.",
    });
    return await page(env, user, "Pattern stopped. Shifts already posted are still on the schedule.");
  }

  if (path === "/agency/schedule/patterns/delete") {
    if (!teamId || !graphAvailable(env)) {
      return await page(env, user, "Cannot delete a shift until Graph and the Shifts team are configured.");
    }
    const postId = String(form.get("postId") ?? "");
    const post = await env.DB.prepare(
      `SELECT p.id, p.graph_shift_id, p.deleted_at, r.user_id, r.scheduling_group_id
         FROM shift_pattern_posts p JOIN shift_patterns r ON r.id = p.pattern_id
        WHERE p.id = ?1 AND r.team_id = ?2`
    )
      .bind(postId, teamId)
      .first<{
        id: string; graph_shift_id: string | null; deleted_at: string | null;
        user_id: string; scheduling_group_id: string;
      }>();
    if (!post?.graph_shift_id || post.deleted_at) return new Response("no posted shift to delete", { status: 404 });
    try {
      const live = await getShift(env, teamId, post.graph_shift_id);
      const shared = live.sharedShift;
      if (live.id !== post.graph_shift_id || live.userId !== post.user_id ||
          live.schedulingGroupId !== post.scheduling_group_id || live.isStagedForDeletion || live.draftShift ||
          !shared || graphInstant(shared.startDateTime) <= Date.now()) {
        return await page(env, user, "Only a future published shift with verified ownership and no staged edits can be deleted here.");
      }
      await deleteShift(env, teamId, post.graph_shift_id, user.email);
    } catch {
      return await page(env, user, "Deletion could not be confirmed. Review the shift in Teams before retrying.");
    }
    await env.DB.prepare(
      `UPDATE shift_pattern_posts SET deleted_at = datetime('now'), deleted_by = ?2 WHERE id = ?1`
    )
      .bind(post.id, user.email)
      .run();
    await appendAudit(env.DB, {
      actor: user.email,
      action: "shift_deleted",
      subject: post.graph_shift_id,
      detail: "Named delete. The pattern was not edited.",
    });
    return await page(env, user, "Shift deleted. The pattern is unchanged.");
  }

  if (path === "/agency/schedule/patterns/run") {
    const result = await postShiftPatterns(env, user.email);
    return await page(env, user, result.detail);
  }

  return new Response("not found", { status: 404 });
}
