import { easternShift } from "../lib/timezone";
import { parseRule, type RuleInput } from "./rules";

const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type PreviewRow = { sourceId: string; rule?: RuleInput; issue?: string };
type Fields = Record<string, unknown>;

function record(value: unknown): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Expected a JSON object.");
  return value as Fields;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 200) throw new Error(`Invalid ${field}.`);
  return value.trim();
}

/** Preview a normalized export and operator-supplied group/weekday mappings.
 * Keep raw rows and the preview in request memory only. */
export async function previewLegacyImport(text: string, roster: ReadonlyArray<{ id: string; email: string | null }>, today: string) {
  if (new TextEncoder().encode(text).length > 128_000) throw new Error("The normalized export must be 128 KB or smaller.");
  let input: Fields;
  try {
    input = record(JSON.parse(text) as unknown);
  } catch {
    throw new Error("Enter a normalized JSON export.");
  }
  const { rows, groups, weekdayLookup } = input;
  if (!Array.isArray(rows) || rows.length > 300 || !Array.isArray(groups) || groups.length > 100) {
    throw new Error("Supply rows and groups arrays with up to 300 rows and 100 groups.");
  }
  const lookup = record(weekdayLookup);
  const mappedGroups = groups.map(record);
  const groupIds = new Set<string>();
  for (const group of mappedGroups) {
    const id = requiredText(group.id, "group ID");
    requiredText(group.name, "group name");
    if (groupIds.has(id) || typeof group.active !== "boolean" ||
        !Array.isArray(group.members) || group.members.some((member) => typeof member !== "string")) {
      throw new Error("Invalid or duplicate scheduling group mapping.");
    }
    groupIds.add(id);
  }
  const seen = new Map<string, number>();
  for (const row of rows) {
    const sourceId = requiredText(record(row).sourceId, "source ID");
    seen.set(sourceId, (seen.get(sourceId) ?? 0) + 1);
  }
  const resolved: PreviewRow[] = rows.map((value) => {
    const row = record(value);
    const sourceId = requiredText(row.sourceId, "source ID");
    try {
      if (seen.get(sourceId)! > 1) throw new Error("Duplicate source ID.");
      const claims = requiredText(row.claims, "employee Claims");
      const email = claims.split("|").at(-1)?.toLowerCase();
      const people = roster.filter((person) => person.email?.toLowerCase() === email);
      if (people.length !== 1) throw new Error("Employee has no unique active directory match.");
      const label = requiredText(row.group, "group label");
      const candidates = mappedGroups.filter((group) => group.active === true && group.name === label);
      if (candidates.length !== 1) throw new Error("Scheduling group has no unique active match.");
      const group = candidates[0]!;
      if (!(group.members as string[]).includes(people[0]!.id)) throw new Error("Employee is absent from the group mapping.");
      if (!Array.isArray(row.weekdays) || typeof row.active !== "boolean") throw new Error("Invalid weekday or active field.");

      const form = new FormData();
      form.set("employee", people[0]!.id);
      form.set("group", String(group.id));
      form.set("start", requiredText(row.start, "start time"));
      form.set("end", requiredText(row.end, "end time"));
      form.set("from", today);
      form.set("enabled", row.active ? "1" : "0");
      for (const item of row.weekdays) {
        const choice = record(item);
        const name = requiredText(choice.name, "weekday name");
        const index = days.indexOf(name);
        if (index < 0 || !Number.isInteger(choice.lookupId) || !Object.hasOwn(lookup, name) ||
            choice.lookupId !== lookup[name]) {
          throw new Error("Weekday name or lookup ID disagrees with the supplied mapping.");
        }
        form.append("weekday", String(index));
      }
      return { sourceId, rule: parseRule(form, today) };
    } catch (error) {
      return { sourceId, issue: error instanceof Error ? error.message : "Invalid row." };
    }
  });
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const digest = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { digest, rows: resolved };
}

export function sampleRuleUtc(rule: RuleInput, date: string): string {
  const interval = easternShift(date, rule.start, rule.end);
  if (!interval) return "Invalid Eastern interval";
  return `${new Date(interval.start).toISOString()} – ${new Date(interval.end).toISOString()}`;
}
