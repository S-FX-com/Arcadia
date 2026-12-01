import { can, type UserRecord } from "../lib/rbac";
import { isLocalDevRequest } from "../lib/sso";
import { localDate, SCHEDULE_ZONE } from "../lib/timezone";
import { previewLegacyImport, sampleRuleUtc } from "../schedule/legacy-import";
import { planShifts } from "../schedule/planner";
import { scheduleTeamId } from "../schedule/post-patterns";
import {
  listRuleVersions, parseRule, saveRule, upcomingRuleOccurrences, WEEKDAYS, type ScheduleRule,
} from "../schedule/rules";
import { html, rejectCrossOrigin, Shell } from "./shell";

const path = "/agency/schedule/manage";

export function canOpenRuleEditor(request: Request, env: Env, user: UserRecord): boolean {
  return isLocalDevRequest(env, request) && can(user, "admin_users");
}

function csvCell(raw: string | number | null): string {
  const value = String(raw ?? "");
  const safe = /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export async function handleRuleEditor(request: Request, env: Env, user: UserRecord): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (url.pathname !== path && url.pathname !== path + "/export" && url.pathname !== path + "/import") return undefined;
  if (!isLocalDevRequest(env, request)) return new Response("Not found", { status: 404 });
  if (!canOpenRuleEditor(request, env, user)) return new Response("Forbidden", { status: 403 });
  if ((url.pathname.endsWith("/import") && request.method !== "POST") ||
      (request.method !== "GET" && (request.method !== "POST" || url.pathname.endsWith("/export")))) {
    return new Response("Method not allowed", { status: 405 });
  }
  const team = await scheduleTeamId(env);
  if (!team) return html(<Shell title="Manage Schedule" heading="Manage Schedule" user={user} current="schedule">
    <p>Set a local Shifts team ID on the <a href="/agency/schedule">Schedule</a> page first.</p>
  </Shell>);

  if (request.method === "POST") {
    const crossOrigin = rejectCrossOrigin(request);
    if (crossOrigin) return crossOrigin;
    if (request.headers.get("Origin") !== url.origin) return new Response("Origin required", { status: 403 });
  }
  if (url.pathname.endsWith("/import")) {
    const { results } = await env.DB.prepare(`
      SELECT p.aad_id AS id, p.mail AS email FROM directory_profiles p
       WHERE p.account_enabled = 1 AND p.user_type = 'Member'
        AND NOT EXISTS (SELECT 1 FROM directory_ignored i WHERE i.aad_id = p.aad_id)
    `).all<{ id: string; email: string | null }>();
    try {
      const importForm = await request.formData();
      const preview = await previewLegacyImport(String(importForm.get("export") ?? ""), results, localDate(new Date()));
      const valid = preview.rows.filter((row) => row.rule).length;
      const response = html(<Shell title="Import preview" heading="SharePoint import preview" user={user} current="schedule">
        <p><a href={path}>Back to Manage Schedule</a></p>
        <p>{valid} mapped · {preview.rows.length - valid} need review. No rules were saved.</p>
        <p>Export SHA-256 <code>{preview.digest}</code></p>
        <table><thead><tr><th>Source row</th><th>Mapping</th><th>Winter sample (UTC)</th><th>Summer sample (UTC)</th></tr></thead>
          <tbody>{preview.rows.map((row, index) => <tr key={index}><td>{row.sourceId}</td>
            <td>{row.rule ? `${row.rule.employee} · ${row.rule.group} · ${row.rule.enabled ? "Enabled" : "Disabled"}` : row.issue}</td>
            <td>{row.rule ? sampleRuleUtc(row.rule, "2026-01-12") : ""}</td>
            <td>{row.rule ? sampleRuleUtc(row.rule, "2026-07-13") : ""}</td>
          </tr>)}</tbody>
        </table>
      </Shell>);
      response.headers.set("Cache-Control", "no-store");
      return response;
    } catch (error) {
      return new Response(error instanceof Error ? error.message : "Invalid export", { status: 400,
        headers: { "Cache-Control": "no-store" } });
    }
  }

  const versions = await listRuleVersions(env.DB, team);
  const heads = new Map<string, ScheduleRule>();
  for (const rule of versions) if (!heads.has(rule.id)) heads.set(rule.id, rule);

  if (url.pathname.endsWith("/export")) {
    const rows: Array<Array<string | number | null>> = [
      ["id", "revision", "employeeId", "groupId", "weekdays", "start", "end", "from", "through", "enabled", "timezone"],
      ...[...heads.values()].map((rule) => [rule.id, rule.revision, rule.employee, rule.group,
        WEEKDAYS.filter((_, index) => rule.weekdays & (1 << index)).join("|"),
        rule.start, rule.end, rule.from, rule.through, Number(rule.enabled), SCHEDULE_ZONE]),
    ];
    return new Response(rows.map((row) => row.map(csvCell).join(",")).join("\r\n"), { headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="arcadia-schedule-rules.csv"',
      "Cache-Control": "no-store",
    } });
  }

  const now = new Date();
  const today = localDate(now);
  let selection = heads.get(url.searchParams.get("edit") ?? "");
  const source = heads.get(url.searchParams.get("copy") ?? "");
  let status = 200;
  let message = "";
  let proposed: ScheduleRule | undefined;
  if (request.method === "POST") {
    const form = await request.formData();
    const id = String(form.get("id") ?? "");
    selection = id ? heads.get(id) : undefined;
    const submittedRevision = Number(form.get("revision"));
    const action = form.get("action");
    if (action !== "preview" && action !== "save") return new Response("Unknown action", { status: 400 });
    if ((id && (!selection || selection.revision !== submittedRevision)) || (!id && submittedRevision !== 0)) {
      status = 409;
      message = "The rule changed. Review its current revision before saving.";
    } else {
      try {
        proposed = { ...parseRule(form, today), id: id || crypto.randomUUID(), revision: submittedRevision };
      } catch (error) {
        status = 400;
        message = error instanceof Error ? error.message : "Invalid rule.";
      }
    }
    if (proposed && action === "save") {
      const saved = await saveRule(env.DB, team, proposed, user.email);
      if (saved) return Response.redirect(new URL(path, url).href, 303);
      status = 409;
      message = "The rule, team, or active roster changed. Refresh and verify the selection.";
    }
  }

  const { results: people } = await env.DB.prepare(`
    SELECT p.aad_id AS id, COALESCE(NULLIF(p.display_name, ''), p.aad_id) AS name,
           COALESCE(NULLIF(o.department_override, ''), p.department, '') AS department
      FROM directory_profiles p LEFT JOIN directory_overlay o ON o.aad_id = p.aad_id
     WHERE p.account_enabled = 1 AND p.user_type = 'Member'
       AND NOT EXISTS (SELECT 1 FROM directory_ignored i WHERE i.aad_id = p.aad_id)
     ORDER BY name, id
  `).all<{ id: string; name: string; department: string }>();
  const roster = new Map(people.map((person) => [person.id, person]));
  const selected = proposed ?? selection ?? source;
  const search = url.searchParams.get("search")?.trim().toLowerCase() ?? "";
  const rows = [...heads.values()].filter((rule) => {
    const person = roster.get(rule.employee);
    return [person?.name, person?.department, rule.employee, rule.group]
      .some((field) => field?.toLowerCase().includes(search));
  }).sort((a, b) => (roster.get(a.employee)?.name ?? a.employee).localeCompare(roster.get(b.employee)?.name ?? b.employee));
  const before = proposed ? upcomingRuleOccurrences(versions, now).candidates : [];
  const preview = upcomingRuleOccurrences(
    proposed ? [...versions, { ...proposed, revision: proposed.revision + 1 }] : versions, now
  );
  const plan = planShifts(preview.candidates, { shifts: [], timeOff: [], recorded: new Set() }, +now)
    .filter(({ candidate, disposition }) => disposition !== "past" && (!proposed || candidate.ruleId === proposed.id));
  const issues = preview.issues.filter((issue) => !proposed || issue.ruleId === proposed.id);
  const prior = new Map(before.filter((item) => item.ruleId === proposed?.id && item.start > +now)
    .map((item) => [item.date, item]));
  const delta = plan.map(({ candidate, disposition }) => {
    const previous = prior.get(candidate.date);
    prior.delete(candidate.date);
    const action = !previous ? "Added" : (
      previous.start === candidate.start && previous.end === candidate.end &&
      previous.userId === candidate.userId && previous.groupId === candidate.groupId
    ) ? "Unchanged" : "Changed";
    return { date: candidate.date, action, conflict: disposition === "conflict" };
  });
  const removed = [...prior.keys()];
  const effective = selected?.from && selected.from > today ? selected.from : today;

  const response = html(<Shell title="Manage Schedule" heading="Manage Schedule" user={user} current="schedule">
    <p>Local rule editor · {SCHEDULE_ZONE}. Saved rules stay in local D1. Preview covers rule overlaps and clock errors over the next six weeks.</p>
    <p><a href="/agency/schedule">Calendar</a> · <a href={path + "/export"}>Export CSV</a></p>
    {message ? <p class="banner warn" role="alert">{message}</p> : null}
    <form action={path} method="get">
      <label>Search employee, department or group <input name="search" type="search" value={search} /></label>{" "}
      <button>Search</button>
    </form>
    <table>
      <thead><tr><th>Employee</th><th>Department</th><th>Group ID</th><th>Hours (Eastern)</th><th>Effective dates</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody>{rows.map((rule) => <tr key={rule.id}>
        <td>{roster.get(rule.employee)?.name ?? rule.employee}</td><td>{roster.get(rule.employee)?.department}</td><td>{rule.group}</td>
        <td>{WEEKDAYS.filter((_, i) => rule.weekdays & (1 << i)).join(", ")} · {rule.start}–{rule.end}{rule.end < rule.start ? " overnight" : ""}</td>
        <td>{rule.from} · {rule.through ?? "Open-ended"}</td>
        <td>{rule.enabled ? "Enabled" : "Disabled"} · revision {rule.revision}</td>
        <td><a href={path + "?edit=" + encodeURIComponent(rule.id)}>Edit</a>{" · "}<a href={path + "?copy=" + encodeURIComponent(rule.id)}>Duplicate</a></td>
      </tr>)}</tbody>
    </table>
    <section class="card">
      <h2>{selection ? "Edit rule" : source ? "Duplicate rule" : "New rule"}</h2>
      <form method="post" action={path}>
        <input type="hidden" name="id" value={selection?.id ?? ""} />
        <input type="hidden" name="revision" value={selection?.revision ?? 0} />
        <p><label>Employee <select name="employee" required>
          <option value="">Select</option>
          {selected && !roster.has(selected.employee) ? <option selected value={selected.employee}>Inactive employee</option> : null}
          {people.map((person) => <option key={person.id} value={person.id} selected={person.id === selected?.employee}>{person.name}</option>)}
        </select></label>{" "}
        <label>Scheduling group ID <input name="group" required maxLength={128} value={selected?.group ?? ""} /></label></p>
        <fieldset><legend>Weekdays</legend>{WEEKDAYS.map((day, index) => <label key={day}>
          <input type="checkbox" name="weekday" value={index} checked={Boolean((selected?.weekdays ?? 0) & (1 << index))} /> {day}{" "}
        </label>)}</fieldset>
        <p><label>Start (Eastern) <input name="start" type="time" required value={selected?.start ?? ""} /></label>{" "}
        <label>End (Eastern) <input name="end" type="time" required value={selected?.end ?? ""} /></label></p>
        <p><label><input name="oneOff" type="checkbox" value="1" checked={Boolean(selected?.through && selected.from === selected.through)} /> One-off shift on the effective date</label></p>
        <p><label>Effective from <input name="from" type="date" min={today} required value={effective} /></label>{" "}
        <label>Through (inclusive) <input name="through" type="date" min={today} value={selected?.through ?? ""} /></label></p>
        <p><label><input name="enabled" type="checkbox" value="1" checked={selected?.enabled ?? true} /> Enabled</label></p>
        <button name="action" value="preview">Preview changes</button>{" "}<button name="action" value="save">Save rule</button>
      </form>
    </section>
    <section class="card">
      <h2>Preview a SharePoint export</h2>
      <form method="post" action={path + "/import"}>
        <label>Normalized JSON <textarea name="export" required maxLength={128000} /></label>
        <button>Preview import</button>
      </form>
    </section>
    <section>
      <h2>{proposed ? "Proposed occurrences" : "Next six weeks"}</h2>
      <p>{plan.length} upcoming occurrences · {plan.filter(({ disposition }) => disposition === "conflict").length} overlaps · {issues.length} invalid Eastern intervals</p>
      {issues.slice(0, 12).map(({ ruleId, date }) => <p key={ruleId + date}>{date} · Invalid Eastern interval</p>)}
      {proposed && (delta.length > 0 || removed.length > 0) ? <ul>
        {delta.map(({ date, action, conflict }) => <li key={date}>{date} · {action}{conflict ? " · Overlap" : ""}</li>)}
        {removed.map((date) => <li key={date}>{date} · Removed from future intent</li>)}
      </ul> : null}
    </section>
  </Shell>, status);
  response.headers.set("Cache-Control", "no-store");
  return response;
}
