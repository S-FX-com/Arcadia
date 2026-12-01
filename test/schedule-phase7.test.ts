import { describe, expect, it, vi } from "vitest";
import { easternDay, easternInstant, easternShift, localDate } from "../src/lib/timezone";
import { buildDailySummary } from "../src/schedule/daily-ooo";
import { occurrenceKey, planShifts, type ShiftCandidate } from "../src/schedule/planner";
import { postShiftPatterns, previewShiftPatterns } from "../src/schedule/post-patterns";

const iso = (value: number) => new Date(value).toISOString();
const interval = (startDateTime: string, endDateTime: string) => ({ startDateTime, endDateTime });

describe("Eastern wall clocks", () => {
  it("resolves winter and summer clocks independently and rejects DST gaps and folds", () => {
    expect(iso(easternInstant("2026-01-12", "09:00")!)).toBe("2026-01-12T14:00:00.000Z");
    expect(iso(easternInstant("2026-07-12", "09:00")!)).toBe("2026-07-12T13:00:00.000Z");
    expect(easternInstant("2026-03-08", "02:30")).toBeNull();
    expect(easternInstant("2026-11-01", "01:30")).toBeNull();
    expect(easternInstant("2026-02-29", "09:00")).toBeNull();
    expect(easternInstant("2028-02-29", "09:00")).not.toBeNull();
    expect(easternShift("2026-12-31", "09:00", "09:00")).toBeNull();
  });

  it("computes 23- and 25-hour days and ends an overnight shift on the next local date", () => {
    const spring = easternDay("2026-03-08");
    const fall = easternDay("2026-11-01");
    expect(spring.end - spring.start).toBe(23 * 3_600_000);
    expect(fall.end - fall.start).toBe(25 * 3_600_000);
    const springNight = easternShift("2026-03-07", "22:00", "06:00");
    expect(springNight!.end - springNight!.start).toBe(7 * 3_600_000);
    expect(iso(easternShift("2026-12-31", "22:00", "06:00")!.end)).toBe("2027-01-01T11:00:00.000Z");
    expect(localDate(new Date("2027-01-01T00:30:00Z"))).toBe("2026-12-31");
  });
});

describe("shift planning", () => {
  const candidate: ShiftCandidate = {
    ruleId: "rule1", date: "2026-12-07", userId: "employee1", groupId: "group1",
    start: Date.parse("2026-12-07T14:00:00Z"), end: Date.parse("2026-12-07T22:00:00Z"),
  };
  const snapshot = { recorded: new Set<string>(), shifts: [], timeOff: [] };
  const sharedShift = interval("2026-12-07T09:00:00-05:00", "2026-12-07T17:00:00-05:00");
  const native = { id: "native", userId: candidate.userId, schedulingGroupId: candidate.groupId };

  it("suppresses a native match and treats draft-only, staged deletion, and wrong group as conflicts", () => {
    for (const [shift, expected] of [
      [{ ...native, sharedShift }, "published_match"],
      [{ ...native, draftShift: sharedShift }, "conflict"],
      [{ ...native, sharedShift, isStagedForDeletion: true }, "conflict"],
      [{ ...native, sharedShift, schedulingGroupId: "group2" }, "conflict"],
    ] as const) {
      expect(planShifts([candidate], { ...snapshot, shifts: [shift] }, 0)[0]?.disposition).toBe(expected);
    }
  });

  it("preserves tombstones and past shifts and skips partial confirmed leave only", () => {
    const atEnd = interval("2026-12-07T22:00:00Z", "2026-12-07T23:00:00Z");
    const part = interval("2026-12-07T20:00:00Z", "2026-12-07T23:00:00Z");
    const leave = { id: "leave", userId: candidate.userId };
    expect(planShifts([candidate], { ...snapshot, timeOff: [{ ...leave, draftTimeOff: part, sharedTimeOff: atEnd }] }, 0)[0]?.disposition).toBe("create");
    expect(planShifts([candidate], { ...snapshot, timeOff: [{ ...leave, sharedTimeOff: part }] }, 0)[0]?.disposition).toBe("confirmed_leave");
    expect(planShifts([candidate], { ...snapshot, recorded: new Set([occurrenceKey("rule1", candidate.date)]) }, 0)[0]?.disposition).toBe("recorded");
    expect(planShifts([candidate], snapshot, candidate.start)[0]?.disposition).toBe("past");
  });

  it("flags overlapping desired shifts and allows adjacent split shifts", () => {
    const overlapping = { ...candidate, ruleId: "rule2", start: candidate.end - 1000, end: candidate.end + 1000 };
    const adjacent = { ...overlapping, start: candidate.end };
    expect(planShifts([candidate, overlapping], snapshot, 0).map((row) => row.disposition)).toEqual(["conflict", "conflict"]);
    expect(planShifts([candidate, adjacent], snapshot, 0).map((row) => row.disposition)).toEqual(["create", "create"]);
  });
});

describe("daily confirmed absences", () => {
  it("clips and merges adjacent leave, retains disjoint hours, and reports unresolved people", () => {
    const names = new Map([["a", "Sample A"], ["b", "Sample B"]]);
    const rows = [
      { id: "a1", userId: "a", sharedTimeOff: interval("2026-12-06T05:00:00Z", "2026-12-07T15:00:00Z") },
      { id: "a2", userId: "a", sharedTimeOff: interval("2026-12-07T15:00:00Z", "2026-12-08T05:00:00Z") },
      { id: "b1", userId: "b", sharedTimeOff: interval("2026-12-07T14:00:00Z", "2026-12-07T15:00:00Z") },
      { id: "b2", userId: "b", sharedTimeOff: interval("2026-12-07T18:00:00Z", "2026-12-07T19:00:00Z") },
      { id: "b3", userId: "b", draftTimeOff: interval("2026-12-07T15:00:00Z", "2026-12-07T18:00:00Z") },
      { id: "c", userId: "c", sharedTimeOff: interval("2026-12-07T18:00:00Z", "2026-12-07T19:00:00Z") },
    ];
    const summary = buildDailySummary(rows, names, "2026-12-07");
    expect(summary.unresolved).toBe(1);
    expect(summary.absences.find((person) => person.userId === "a")).toMatchObject({
      allDay: true, intervals: [easternDay("2026-12-07")],
    });
    expect(summary.absences.find((person) => person.userId === "b")?.intervals).toHaveLength(2);
    expect(buildDailySummary(rows, names, "2026-12-08").absences).toEqual([]);
  });
});

describe("pattern preview read budget", () => {
  it("plans a 20 × 5 synthetic week using four D1 reads and three Graph pages, with zero business writes", async () => {
    const patterns = Array.from({ length: 20 }, (_, i) => ({
      id: `r${i}`, user_id: `u${i}`, weekdays: "[1, 2, 3, 4, 5]", start_time: "09:00",
      end_time: "17:00", scheduling_group_id: "g1", label: null, enabled_by: "sample", active_member: 1,
    }));
    const read = vi.fn((sql: string) => ({
      first: async () => ({ value: sql.includes("pattern_horizon") ? "1" : "team1" }),
      all: async () => ({ results: sql.includes("FROM shift_pattern_posts") ? [] : patterns }),
      bind() { return this; },
    }));
    const fetchMock = vi.fn(async (url: string) => Response.json({
      value: url.endsWith("/schedulingGroups")
        ? [{ id: "g1", isActive: true, userIds: patterns.map((pattern) => pattern.user_id) }]
        : [],
    }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const env = {
        GRAPH_TENANT_ID: "tenant", GRAPH_CLIENT_ID: "client", GRAPH_CLIENT_SECRET: "synthetic",
        DB: { prepare: read }, CONTROL: { get: async () => "synthetic" },
      } as unknown as Env;
      const result = await previewShiftPatterns(env, new Date("2026-12-06T06:00:00Z"));
      expect(result.ready && result.plan.length).toBe(100);
      expect(result.ready && result.plan.every((row) => row.disposition === "create")).toBe(true);
      expect(read).toHaveBeenCalledTimes(4);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("legacy publication claims", () => {
  function simulate(postStatus: number) {
    const claims = new Map<string, { pattern_id: string; shift_date: string; graph_shift_id: string | null; deleted_at: null }>();
    const pattern = {
      id: "r1", user_id: "u1", weekdays: "[1]", start_time: "09:00", end_time: "17:00",
      scheduling_group_id: "g1", label: null, enabled_by: "sample", active_member: 1,
    };
    const db = {
      prepare(sql: string) {
        let args: string[] = [];
        return {
          bind(...values: string[]) { args = values; return this; },
          async first() { return { value: sql.includes("pattern_horizon") ? "1" : "team1" }; },
          async all() {
            return { results: sql.includes("FROM shift_pattern_posts") ? [...claims.values()] : [pattern] };
          },
          async run() {
            if (sql.includes("INSERT INTO shift_pattern_posts")) {
              const [id, date, , patternId] = args;
              if ([...claims.values()].some((row) => row.pattern_id === patternId && row.shift_date === date)) {
                return { meta: { changes: 0 } };
              }
              claims.set(id!, { pattern_id: patternId!, shift_date: date!, graph_shift_id: null, deleted_at: null });
            } else if (sql.includes("UPDATE shift_pattern_posts")) {
              claims.get(args[1]!)!.graph_shift_id = args[0]!;
            }
            return { meta: { changes: 1 } };
          },
        };
      },
    };
    const fetchMock = vi.fn(async (url: string, request: RequestInit) => {
      if (request.method === "POST") return Response.json({ id: "remote" }, { status: postStatus });
      if (url.endsWith("/shifts/remote")) return Response.json({
        id: "remote", userId: "u1", schedulingGroupId: "g1",
        sharedShift: interval("2026-12-07T09:00:00Z", "2026-12-07T17:00:00Z"),
      });
      return Response.json({ value: url.endsWith("/schedulingGroups")
        ? [{ id: "g1", isActive: true, userIds: ["u1"] }]
        : [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    return {
      env: {
        GRAPH_TENANT_ID: "tenant", GRAPH_CLIENT_ID: "client", GRAPH_CLIENT_SECRET: "synthetic",
        DB: db, CONTROL: { get: async () => "synthetic" },
      } as unknown as Env,
      claims,
      posts: () => fetchMock.mock.calls.filter(([, request]) => request.method === "POST").length,
    };
  }

  it("posts once when two invocations race; verifies the shared version before recording it", async () => {
    vi.setSystemTime(new Date("2026-12-06T06:00:00Z"));
    const { env, claims, posts } = simulate(201);
    try {
      const results = await Promise.all([postShiftPatterns(env, "manual"), postShiftPatterns(env, "cron")]);
      expect(results.reduce((count, run) => count + run.posted, 0)).toBe(1);
      expect(posts()).toBe(1);
      expect([...claims.values()][0]?.graph_shift_id).toBe("remote");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("keeps an ambiguous failure unconfirmed and suppresses the next POST", async () => {
    vi.setSystemTime(new Date("2026-12-06T06:00:00Z"));
    const { env, claims, posts } = simulate(503);
    try {
      expect((await postShiftPatterns(env, "cron")).posted).toBe(0);
      expect((await postShiftPatterns(env, "manual")).detail).toContain("1 unconfirmed");
      expect(posts()).toBe(1);
      expect([...claims.values()][0]?.graph_shift_id).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
