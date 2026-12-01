import { describe, expect, it } from "vitest";
import { handleRuleEditor } from "../src/approval/schedule-rules";
import { previewLegacyImport } from "../src/schedule/legacy-import";
import { parseRule, upcomingRuleOccurrences, type ScheduleRule } from "../src/schedule/rules";
import type { UserRecord } from "../src/lib/rbac";

const origin = "http://127.0.0.1:8787";
const owner: UserRecord = { email: "dev@localhost", role: "superadmin", active: true, grants: [] };
const dev = { DEV_MODE: "true" } as Env;

describe("local rule editor", () => {
  it("rejects Production hosts, ordinary staff, and disabling the local dev flag", async () => {
    const route = "/agency/schedule/manage";
    expect((await handleRuleEditor(new Request("https://example.com" + route), dev, owner))?.status).toBe(404);
    expect((await handleRuleEditor(new Request(origin + route), dev, { ...owner, role: "lead" }))?.status).toBe(403);
    expect((await handleRuleEditor(new Request(origin + route), {} as Env, owner))?.status).toBe(404);
  });
});

describe("rule versions and Eastern dates", () => {
  const now = new Date("2026-12-01T15:00:00Z");
  const rule: ScheduleRule = {
    id: "r1", revision: 1, employee: "employee", group: "group", weekdays: 1 << 1,
    start: "09:00", end: "17:00", from: "2026-12-01", through: null, enabled: true,
  };

  it("keeps earlier future occurrences intact when an edit starts later", () => {
    const next = { ...rule, revision: 2, from: "2026-12-14", start: "10:00", through: "2026-12-21" };
    const { candidates } = upcomingRuleOccurrences([next, rule], now);
    expect(candidates.map(({ date, start }) => [date, new Date(start).toISOString()])).toEqual([
      ["2026-12-07", "2026-12-07T14:00:00.000Z"], ["2026-12-14", "2026-12-14T15:00:00.000Z"],
      ["2026-12-21", "2026-12-21T15:00:00.000Z"],
    ]);
  });

  it("derives the one-off weekday and rejects a DST gap for that date", () => {
    const form = new FormData();
    for (const [key, value] of Object.entries({
      employee: "employee", group: "group", start: "02:30", end: "04:00", from: "2027-03-14", oneOff: "1", enabled: "1",
    })) form.set(key, value);
    expect(() => parseRule(form, "2026-12-01")).toThrow("invalid Eastern interval");
    form.set("start", "03:30");
    const draft = parseRule(form, "2026-12-01");
    expect(draft).toMatchObject({ weekdays: 1, through: "2027-03-14", enabled: true });
  });
});

describe("SharePoint import mapping preview", () => {
  it("matches Claims addresses and weekday IDs, and flags duplicates and unresolved rows", async () => {
    const weekdays = [{ name: "Monday", lookupId: 7 }];
    const row = { sourceId: "42", claims: "i:0#.f|membership|EXAMPLE@example.com", group: "Front Office",
      weekdays, start: "09:00", end: "17:00", active: false };
    const preview = await previewLegacyImport(JSON.stringify({
      weekdayLookup: { Monday: 7 },
      groups: [{ id: "group", name: "Front Office", active: true, members: ["employee"] }],
      rows: [row, { ...row, sourceId: "43", weekdays: [{ name: "Monday", lookupId: 10 }] },
        { ...row, sourceId: "44" }, { ...row, sourceId: "44" }, { ...row, sourceId: "45", group: "Unknown" }],
    }), [{ id: "employee", email: "example@example.com" }], "2026-12-01");
    expect(preview.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(preview.rows[0]?.rule).toMatchObject({ employee: "employee", group: "group", enabled: false, weekdays: 2 });
    expect(preview.rows.slice(1).map(({ issue }) => issue)).toEqual([
      "Weekday name or lookup ID disagrees with the supplied mapping.", "Duplicate source ID.",
      "Duplicate source ID.", "Scheduling group has no unique active match.",
    ]);
  });
});
