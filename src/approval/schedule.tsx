import {
  createTimeOffRequest,
  graphAvailable,
  listShifts,
  listTeams,
  listTimeOffReasons,
  listTimeOffRequests,
  listTimesOff,
  type ShiftLite,
  type TeamLite,
  type TimeOffLite,
  type TimeOffReasonLite,
} from "../integrations/graph";
import {
  dayLabel,
  daysInRange,
  daySpan,
  formatDateParam,
  easternRangeLabel,
  groupPublishedByDay,
  parseDateParam,
  rangeFor,
  shiftPeriod,
  type CalendarView,
} from "../lib/schedule";
import { calendarDate, easternDay, localDate } from "../lib/timezone";
import { appendAudit } from "../lib/audit";
import {
  can,
  requireCapability,
  UnauthorizedError,
  type Identity,
  type UserRecord,
} from "../lib/rbac";
import { buildDailySummary } from "../schedule/daily-ooo";
import { scheduleTeamId } from "../schedule/post-patterns";
import { canOpenRuleEditor, handleRuleEditor } from "./schedule-rules";
import { handlePatternRoutes, loadPatternContext, PatternSection } from "./patterns";
import { html, Pill, rejectCrossOrigin, Shell } from "./shell";

type PublishedDays<T> = ReturnType<typeof groupPublishedByDay<T>>;
interface CalendarPerson {
  id: string;
  displayName: string;
  department: string | null;
}

interface TimeOffRow {
  id: string;
  graph_request_id: string | null;
  requested_by: string;
  start_date: string;
  end_date: string;
  status: "pending" | "approved" | "declined";
  filed_at: string;
  last_synced_at: string | null;
}

function navHref(view: CalendarView, date: Date, employee: string, department: string): string {
  const params = new URLSearchParams({ view, date: formatDateParam(date) });
  if (employee) params.set("employee", employee);
  if (department) params.set("department", department);
  return `/agency/schedule?${params}`;
}

function nameFor(id: string | undefined, names: Record<string, string>): string {
  if (!id) return "unassigned";
  return names[id] ?? "Unresolved staff member";
}

// ---------------------------------------------------------------------------
// Calendar grid
// ---------------------------------------------------------------------------

function CalendarGrid(props: {
  view: CalendarView;
  days: Date[];
  shiftsByDay: PublishedDays<ShiftLite>;
  timeOffByDay: PublishedDays<TimeOffLite>;
  names: Record<string, string>;
}) {
  const { view, days, shiftsByDay, timeOffByDay, names } = props;
  return (
    <div class={`schedule-grid schedule-${view}`}>
      {days.map((day) => {
        const key = formatDateParam(day);
        const bounds = easternDay(key);
        const shifts = shiftsByDay.get(key) ?? [];
        const timeOff = timeOffByDay.get(key) ?? [];
        return (
          <div class="schedule-day">
            <h4>{dayLabel(day)}</h4>
            {shifts.length === 0 && timeOff.length === 0 ? (
              <p class="empty">nothing scheduled</p>
            ) : (
              <>
                {shifts.map(({ item: s, interval }) => (
                  <p key={s.id} class="schedule-shift">
                    <small class="muted">
                      {easternRangeLabel(interval, bounds)}
                    </small>{" "}
                    {nameFor(s.userId, names)}
                    {s.sharedShift?.displayName ? <small class="muted"> · {s.sharedShift.displayName}</small> : null}
                  </p>
                ))}
                {timeOff.map(({ item: t, interval, allDay }) => (
                  <p key={t.id} class="schedule-timeoff">
                    <span class="tag">off</span> {nameFor(t.userId, names)} · {allDay ? "All day" : easternRangeLabel(interval, bounds)}
                  </p>
                ))}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function SchedulePage(props: {
  user: UserRecord;
  aadId?: string;
  configured: boolean;
  graphOk: boolean;
  view: CalendarView;
  date: Date;
  days: Date[];
  shiftsByDay: PublishedDays<ShiftLite>;
  timeOffByDay: PublishedDays<TimeOffLite>;
  names: Record<string, string>;
  loadError?: string;
  reasons: TimeOffReasonLite[];
  myRequests: TimeOffRow[];
  people: CalendarPerson[];
  employee: string;
  department: string;
  today: Date;
  todayOff: ReturnType<typeof buildDailySummary>;
  canAdmin: boolean;
  actionError?: string;
  showRuleEditor?: boolean;
  /** Graph group id stored as schedule.team_id, when an admin has set one. */
  currentTeamId?: string;
  teamOptions: TeamLite[];
  teamOptionsSource: "graph" | "local" | "none";
  /** The pattern form, for admin_users holders. */
  showPatterns?: boolean;
  patterns?: Awaited<ReturnType<typeof loadPatternContext>>;
}) {
  const {
    user,
    aadId,
    configured,
    graphOk,
    view,
    date,
    days,
    shiftsByDay,
    timeOffByDay,
    names,
    loadError,
    reasons,
    myRequests,
    people, employee, department, today, todayOff,
    canAdmin,
    actionError,
    currentTeamId,
    teamOptions,
    teamOptionsSource,
  } = props;

  const departments = [...new Set(people.flatMap((person) => person.department ? [person.department] : []))].sort();
  const href = (target: CalendarView, day: Date) => navHref(target, day, employee, department);
  const todayBounds = easternDay(formatDateParam(today));

  return (
    <Shell
      title="Arcadia — schedule"
      heading="Schedule"
      user={user}
      current="schedule"
      lede="Published shifts and confirmed time off from Teams Shifts. Times are shown in Eastern Time."
      status={
        !graphOk ? (
          <Pill tone="warn">Graph · not connected</Pill>
        ) : !configured ? (
          <Pill tone="warn">Shifts team · not configured</Pill>
        ) : loadError ? (
          <Pill tone="warn">Schedule unavailable</Pill>
        ) : (
          <Pill tone="ok">Connected</Pill>
        )
      }
    >
      {!graphOk ? (
        <div class="banner warn">
          <span>
            <strong>Graph is not connected.</strong> Credentials or consent are missing —
            this page has nothing live to show.
          </span>
        </div>
      ) : null}
      {!configured ? <p>schedule.team_id is not set.</p> : null}
      {loadError ? (
        <div class="banner warn">
          <span>
            <strong>Schedule read failed.</strong> {loadError}
          </span>
        </div>
      ) : null}
      {actionError ? (
        <p class="banner warn">{actionError}</p>
      ) : null}

      {props.showRuleEditor ? <p><a href="/agency/schedule/manage">Manage Schedule</a></p> : null}
      {canAdmin ? (
        <section class="card">
          <h3>Configure the Shifts team</h3>
          {currentTeamId ? (
            <p>
              <small class="muted">
                Currently: <code>{currentTeamId}</code>
                {teamOptions.find((t: TeamLite) => t.id === currentTeamId)
                  ? ` — ${teamOptions.find((t: TeamLite) => t.id === currentTeamId)?.displayName}`
                  : ""}
              </small>
            </p>
          ) : null}
          <form class="inline" method="post" action="/agency/schedule/config">
            {teamOptions.length > 0 ? (
              <>
                <select name="teamId">
                  <option value="">— choose a Team —</option>
                  {teamOptions.map((t: TeamLite) => (
                    <option value={t.id} selected={t.id === currentTeamId}>
                      {t.displayName}
                    </option>
                  ))}
                </select>{" "}
              </>
            ) : null}
            <input
              type="text"
              name="teamIdManual"
              placeholder={teamOptions.length > 0 ? "or paste a different group id" : "Graph group id of the Team"}
              size={32}
            />{" "}
            <button type="submit">Save</button>
          </form>
          <p>
            <small class="muted">
              {teamOptionsSource === "graph"
                ? `${teamOptions.length} Team${teamOptions.length === 1 ? "" : "s"} read live from Microsoft 365.`
                : teamOptionsSource === "local"
                  ? `${teamOptions.length} Team${teamOptions.length === 1 ? "" : "s"} already bound to a client. The full tenant list needs Group.Read.All consent, not yet granted — until then this is drawn from what's already been bound.`
                  : "No Teams to pick from yet — paste the Graph group id directly."}
            </small>
          </p>
        </section>
      ) : null}

      <h2 id="calendar">
        Shifts — {view === "week" ? "week" : "month"} of {formatDateParam(days[0] ?? date)}
      </h2>
      <p class="jump">
        <a href={href(view, shiftPeriod(view, date, -1))}>← previous</a>
        <a href={href("week", today)}>today</a>
        <a href={href(view, shiftPeriod(view, date, 1))}>next →</a>
        <a href={href(view === "week" ? "month" : "week", date)}>
          switch to {view === "week" ? "month" : "week"} view
        </a>
      </p>
      {configured && graphOk && !loadError ? (
        <>
          <form method="get" action="/agency/schedule" class="inline">
            <input type="hidden" name="view" value={view} />
            <input type="hidden" name="date" value={formatDateParam(date)} />
            <label>Employee{" "}
              <select name="employee">
                <option value="">Everyone</option>
                {people.map((person) => (
                  <option value={person.id} selected={employee === person.id}>{person.displayName}</option>
                ))}
              </select>
            </label>
            <label>Department{" "}
              <select name="department">
                <option value="">All departments</option>
                {departments.map((name) => <option value={name} selected={department === name}>{name}</option>)}
              </select>
            </label>
            <button type="submit">Apply filters</button>
          </form>
          <CalendarGrid view={view} days={days} shiftsByDay={shiftsByDay} timeOffByDay={timeOffByDay} names={names} />
          <section class="card">
            <h3>Out of office today · {dayLabel(today)}</h3>
            {todayOff.unresolved ? <p>Some absences could not be matched to the staff directory.</p> : null}
            {todayOff.absences.length ? (
              <ul>{todayOff.absences.map(({ userId, name, intervals, allDay }) => (
                <li key={userId}>
                  {name || "Unresolved staff member"} · {allDay ? "All day" : intervals.map((interval) =>
                    easternRangeLabel(interval, todayBounds)).join(", ")}
                </li>
              ))}</ul>
            ) : <p>No confirmed absences today.</p>}
          </section>
        </>
      ) : (
        <p class="empty">Live schedule data is unavailable.</p>
      )}

      <h2 id="request">Request time off</h2>
      <p><a href="https://teams.microsoft.com/">Open Microsoft Teams</a> and select Shifts to submit or track a request.</p>
      {aadId ? (
        <section class="card">
          <form method="post" action="/agency/schedule/request-time-off">
            <p>
              <label>
                Start <input type="date" name="startDate" required />
              </label>{" "}
              <label>
                End <input type="date" name="endDate" required />
              </label>
            </p>
            {reasons.length > 0 ? (
              <p>
                <select name="timeOffReasonId">
                  <option value="">(no reason category)</option>
                  {reasons.map((r) => (
                    <option value={r.id}>{r.displayName ?? r.id}</option>
                  ))}
                </select>
              </p>
            ) : null}
            <button class="primary" type="submit">
              File request
            </button>
            <p>
              <small class="muted">
                Filing is not a commitment — nothing changes until your manager approves it in Shifts.
              </small>
            </p>
          </form>
        </section>
      ) : (
        <p class="banner warn">Sign in through Microsoft (not the dev bypass) to file a time-off request.</p>
      )}

      <h3 id="myrequests">Your requests ({myRequests.length})</h3>
      {aadId && configured && graphOk ? (
        <form class="inline" method="post" action="/agency/schedule/sync">
          <button type="submit">Refresh request status from Shifts</button>
        </form>
      ) : null}
      {myRequests.length === 0 ? (
        <p class="empty">Nothing filed.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Dates</th>
              <th>Days</th>
              <th>Status</th>
              <th>Filed</th>
            </tr>
          </thead>
          <tbody>
            {myRequests.map((r) => (
              <tr>
                <td>
                  {r.start_date} – {r.end_date}
                </td>
                <td>{daySpan(r.start_date, r.end_date)}</td>
                <td>
                  <Pill tone={r.status === "approved" ? "ok" : r.status === "declined" ? "danger" : "warn"}>
                    {r.graph_request_id ? `${r.status} · last recorded` : "Filing unconfirmed"}
                  </Pill>
                </td>
                <td>
                  <small class="muted">{r.filed_at}</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {props.showPatterns && props.patterns ? (
        <PatternSection
          configured={configured}
          patterns={props.patterns.patterns}
          posts={props.patterns.posts}
          people={props.patterns.people}
          groups={props.patterns.groups}
        />
      ) : null}
    </Shell>
  );
}

// ---------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------

async function loadCalendarData(
  env: Env,
  range: ReturnType<typeof rangeFor>,
  today: Date,
  employee: string,
  department: string
) {
  const teamId = await scheduleTeamId(env);
  const graphOk = graphAvailable(env);
  const empty = {
    teamId, graphOk,
    shiftsByDay: new Map() as PublishedDays<ShiftLite>,
    timeOffByDay: new Map() as PublishedDays<TimeOffLite>,
    todayOff: { absences: [], unresolved: 0 } as ReturnType<typeof buildDailySummary>,
    names: {} as Record<string, string>,
    people: [] as CalendarPerson[],
    reasons: [] as TimeOffReasonLite[],
    loadError: undefined as string | undefined,
  };
  if (!teamId || !graphOk) return empty;

  try {
    const [shifts, timeOff, reasons, roster] = await Promise.all([
      listShifts(env, teamId),
      listTimesOff(env, teamId),
      listTimeOffReasons(env, teamId).catch(() => [] as TimeOffReasonLite[]),
      env.DB.prepare(
        `SELECT p.aad_id AS id, TRIM(p.display_name) AS displayName,
                COALESCE(NULLIF(TRIM(o.department_override), ''), NULLIF(TRIM(p.department), '')) AS department
           FROM directory_profiles p
           LEFT JOIN directory_overlay o ON o.aad_id = p.aad_id
          WHERE p.account_enabled = 1 AND TRIM(p.display_name) != ''
            AND NOT EXISTS (SELECT 1 FROM directory_ignored i WHERE i.aad_id = p.aad_id)
          ORDER BY p.display_name, p.aad_id`
      ).all<CalendarPerson>(),
    ]);
    const people = roster.results;
    const byId = new Map(people.map((person) => [person.id, person]));
    const matches = (item: { userId?: string }) =>
      (!employee || item.userId === employee) &&
      (!department || (item.userId !== undefined && byId.get(item.userId)?.department === department));
    return {
      teamId, graphOk, people, reasons,
      names: Object.fromEntries(people.map((person) => [person.id, person.displayName])),
      shiftsByDay: groupPublishedByDay(shifts.filter(matches), range, (s) => s.sharedShift),
      timeOffByDay: groupPublishedByDay(timeOff.filter(matches), range, (t) => t.sharedTimeOff),
      todayOff: buildDailySummary(timeOff, new Map(people.map((person) => [person.id, person.displayName])), formatDateParam(today)),
      loadError: undefined,
    };
  } catch {
    return { ...empty, loadError: "The live records could not be read. Try refreshing the schedule." };
  }
}

interface TeamOptionsResult {
  options: TeamLite[];
  source: "graph" | "local" | "none";
}

/**
 * Options for the config picker. Live tenant enumeration first (needs
 * Group.Read.All, which may not be granted); falling back to Teams already
 * bound to a client when that comes back empty. The manual text field on the
 * page covers whatever is in neither list — this never blocks configuration,
 * it only helps find the id.
 */
async function loadTeamOptions(env: Env): Promise<TeamOptionsResult> {
  const tenantWide = await listTeams(env);
  if (tenantWide.length > 0) return { options: tenantWide, source: "graph" };

  const known = (
    await env.DB.prepare(
      `SELECT external_id AS id, MIN(label) AS displayName FROM client_bindings WHERE type = 'team' GROUP BY external_id ORDER BY displayName`
    ).all<TeamLite>()
  ).results;
  return { options: known, source: known.length > 0 ? "local" : "none" };
}

async function renderSchedulePage(
  env: Env,
  user: UserRecord,
  identity: Identity,
  url: URL,
  actionError?: string,
  showRuleEditor = false
): Promise<Response> {
  const view: CalendarView = url.searchParams.get("view") === "month" ? "month" : "week";
  const today = calendarDate(localDate(new Date()))!;
  const date = parseDateParam(url.searchParams.get("date"), today);
  const employee = url.searchParams.get("employee") ?? "";
  const department = url.searchParams.get("department") ?? "";
  const range = rangeFor(view, date);
  const days = daysInRange(range);

  const calendar = await loadCalendarData(env, range, today, employee, department);
  const myRequests = (
    await env.DB.prepare(
      `SELECT id, graph_request_id, requested_by, start_date, end_date, status, filed_at, last_synced_at
         FROM time_off_requests WHERE lower(requested_by) = ?1 ORDER BY start_date DESC LIMIT 50`
    )
      .bind(user.email.toLowerCase())
      .all<TimeOffRow>()
  ).results;
  const canAdmin = can(user, "admin_users");
  const teamOptions = canAdmin ? await loadTeamOptions(env) : { options: [], source: "none" as const };
  const patterns = canAdmin ? await loadPatternContext(env) : undefined;

  return html(
    <SchedulePage
      user={user}
      showRuleEditor={showRuleEditor}
      {...(identity.aadId ? { aadId: identity.aadId } : {})}
      configured={Boolean(calendar.teamId)}
      graphOk={calendar.graphOk}
      view={view}
      date={date}
      days={days}
      shiftsByDay={calendar.shiftsByDay}
      timeOffByDay={calendar.timeOffByDay}
      names={calendar.names}
      {...(calendar.loadError ? { loadError: calendar.loadError } : {})}
      reasons={calendar.reasons}
      myRequests={myRequests}
      people={calendar.people}
      employee={employee}
      department={department}
      today={today}
      todayOff={calendar.todayOff}
      canAdmin={canAdmin}
      showPatterns={canAdmin}
      {...(patterns ? { patterns } : {})}
      {...(actionError ? { actionError } : {})}
      {...(calendar.teamId ? { currentTeamId: calendar.teamId } : {})}
      teamOptions={teamOptions.options}
      teamOptionsSource={teamOptions.source}
    />
  );
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

function backToSchedule(anchor?: string): Response {
  return new Response(null, { status: 303, headers: { Location: `/agency/schedule${anchor ? `#${anchor}` : ""}` } });
}

async function fileTimeOff(env: Env, user: UserRecord, identity: Identity, form: FormData): Promise<Response> {
  requireCapability(user, "view_board");
  if (!identity.aadId) {
    return await renderSchedulePage(
      env,
      user,
      identity,
      new URL("https://arcadia.s-fx.com/agency/schedule"),
      "Sign in through Microsoft to file a time-off request."
    );
  }
  const startDate = String(form.get("startDate") ?? "");
  const endDate = String(form.get("endDate") ?? "");
  if (!calendarDate(startDate) || !calendarDate(endDate) || endDate < startDate) {
    return await renderSchedulePage(
      env,
      user,
      identity,
      new URL("https://arcadia.s-fx.com/agency/schedule"),
      "Enter a valid start and end date, with the end on or after the start."
    );
  }
  const timeOffReasonId = String(form.get("timeOffReasonId") ?? "").trim() || undefined;

  const id = crypto.randomUUID();
  let graphId: string | undefined;
  let filingError: string | undefined;
  const teamId = await scheduleTeamId(env);
  if (teamId && graphAvailable(env)) {
    try {
      const created = await createTimeOffRequest(
        env,
        teamId,
        {
          senderUserId: identity.aadId,
          startDateTime: `${startDate}T00:00:00.000Z`,
          endDateTime: `${endDate}T23:59:59.000Z`,
          ...(timeOffReasonId ? { timeOffReasonId } : {}),
        },
        user.email
      );
      graphId = created.graphId;
    } catch {
      filingError = "Graph could not confirm filing.";
    }
  }

  // Recorded regardless of whether Shifts filing succeeded: the ask itself
  // must not silently disappear because Graph hiccuped (surface, never
  // absorb). A row with no graph_request_id renders as "not filed in Shifts"
  // so nobody mistakes it for something a manager has actually seen.
  await env.DB.prepare(
    `INSERT INTO time_off_requests (id, graph_request_id, requested_by, start_date, end_date)
     VALUES (?1, ?2, ?3, ?4, ?5)`
  )
    .bind(id, graphId ?? null, user.email, startDate, endDate)
    .run();
  await appendAudit(env.DB, {
    actor: user.email,
    action: "time_off_requested",
    subject: id,
    detail: `${startDate} – ${endDate}${filingError ? " (Shifts filing failed)" : ""}`,
  });

  if (filingError) {
    return await renderSchedulePage(
      env,
      user,
      identity,
      new URL("https://arcadia.s-fx.com/agency/schedule"),
      "Arcadia recorded a receipt. Check Teams Shifts or contact your manager before submitting again."
    );
  }
  return backToSchedule("myrequests");
}

/** Refresh the status of the signed-in person's own pending requests from Shifts. */
async function syncSelf(env: Env, user: UserRecord, identity: Identity): Promise<Response> {
  requireCapability(user, "view_board");
  const teamId = await scheduleTeamId(env);
  if (!identity.aadId || !teamId || !graphAvailable(env)) return backToSchedule("myrequests");

  // Status only moves on an unambiguous 'approved'/'declined' from Graph —
  // anything else stays 'pending' rather than guessing (never invent).
  const mine = (
    await env.DB.prepare(
      `SELECT id, graph_request_id FROM time_off_requests
        WHERE lower(requested_by) = ?1 AND status = 'pending' AND graph_request_id IS NOT NULL`
    )
      .bind(user.email.toLowerCase())
      .all<{ id: string; graph_request_id: string }>()
  ).results;
  if (mine.length > 0) {
    const graphRequests = (await listTimeOffRequests(env, teamId)).filter((r) => r.senderUserId === identity.aadId);
    const byId = new Map(graphRequests.map((r) => [r.id, r]));
    for (const row of mine) {
      const match = byId.get(row.graph_request_id);
      const state = match?.state?.toLowerCase();
      if (state === "approved" || state === "declined") {
        await env.DB.prepare(
          `UPDATE time_off_requests SET status = ?2, decided_at = datetime('now'), last_synced_at = datetime('now') WHERE id = ?1`
        )
          .bind(row.id, state)
          .run();
      } else {
        await env.DB.prepare(`UPDATE time_off_requests SET last_synced_at = datetime('now') WHERE id = ?1`)
          .bind(row.id)
          .run();
      }
    }
  }

  await appendAudit(env.DB, { actor: user.email, action: "schedule_synced", subject: user.email });
  return backToSchedule("myrequests");
}

async function setScheduleTeam(env: Env, user: UserRecord, form: FormData): Promise<Response> {
  requireCapability(user, "admin_users");
  // A pasted id always wins over the dropdown — the dropdown is a convenience
  // over two best-effort lists, not the only way to name a Team.
  const manual = String(form.get("teamIdManual") ?? "").trim();
  const teamId = manual || String(form.get("teamId") ?? "").trim();
  if (!teamId) return new Response("choose a Team or paste a group id", { status: 400 });
  await env.DB.prepare(
    `INSERT INTO config (key, value, updated_by) VALUES ('schedule.team_id', ?1, ?2)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = datetime('now')`
  )
    .bind(teamId, user.email)
    .run();
  await appendAudit(env.DB, { actor: user.email, action: "schedule_team_configured", subject: teamId });
  return backToSchedule();
}

const POST_PATHS = new Set(["/agency/schedule/request-time-off", "/agency/schedule/sync", "/agency/schedule/config"]);

/** Router for /agency/schedule*. Returns undefined for paths it does not own. */
export async function handleScheduleRoutes(
  request: Request,
  env: Env,
  user: UserRecord,
  identity: Identity
): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== "/agency/schedule" && !path.startsWith("/agency/schedule/")) return undefined;

  try {
    // Every active role can read the published schedule.
    requireCapability(user, "view_board");

    const rulesResponse = await handleRuleEditor(request, env, user);
    if (rulesResponse) return rulesResponse;

    const patternResponse = await handlePatternRoutes(request, env, user);
    if (patternResponse) return patternResponse;

    if (request.method === "GET" && path === "/agency/schedule") {
      return await renderSchedulePage(env, user, identity, url, undefined, canOpenRuleEditor(request, env, user));
    }

    if (!POST_PATHS.has(path)) return new Response("not found", { status: 404 });
    if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
    const crossOrigin = rejectCrossOrigin(request);
    if (crossOrigin) return crossOrigin;
    const form = await request.formData();

    switch (path) {
      case "/agency/schedule/request-time-off":
        return await fileTimeOff(env, user, identity, form);
      case "/agency/schedule/sync":
        return await syncSelf(env, user, identity);
      default:
        return await setScheduleTeam(env, user, form);
    }
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return new Response(`Forbidden: ${err.message}`, { status: 403 });
    }
    throw err;
  }
}
