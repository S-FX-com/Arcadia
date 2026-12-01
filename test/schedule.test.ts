// Calendar math for the Schedule surface. Date-range bugs are the ones that
// look right until the boundary — every test here targets an edge: the
// Sunday that must wrap back to Monday, the inclusive end of a range, the
// year rollover a month-view "next" has to cross.

import { describe, expect, it } from "vitest";
import {
  daySpan,
  daysInRange,
  formatDateParam,
  groupPublishedByDay,
  monthRange,
  parseDateParam,
  shiftPeriod,
  weekRange,
} from "../src/lib/schedule";

describe("weekRange", () => {
  it("is Monday–Sunday for a date that falls mid-week", () => {
    const r = weekRange(new Date("2026-08-27T10:00:00Z")); // Thursday
    expect(formatDateParam(r.start)).toBe("2026-08-24"); // Monday
    expect(formatDateParam(r.end)).toBe("2026-08-30"); // Sunday
  });

  it("wraps a Sunday back to its own Monday, not forward", () => {
    const r = weekRange(new Date("2026-08-30T10:00:00Z")); // Sunday
    expect(formatDateParam(r.start)).toBe("2026-08-24");
    expect(formatDateParam(r.end)).toBe("2026-08-30");
  });

  it("is idempotent on the Monday itself", () => {
    const r = weekRange(new Date("2026-08-24T00:00:00Z"));
    expect(formatDateParam(r.start)).toBe("2026-08-24");
  });
});

describe("monthRange", () => {
  it("spans the full calendar month, short months included", () => {
    const feb = monthRange(new Date("2026-02-15T00:00:00Z"));
    expect(formatDateParam(feb.start)).toBe("2026-02-01");
    expect(formatDateParam(feb.end)).toBe("2026-02-28"); // 2026 is not a leap year
  });

  it("handles a 31-day month", () => {
    const aug = monthRange(new Date("2026-08-01T00:00:00Z"));
    expect(formatDateParam(aug.end)).toBe("2026-08-31");
  });
});

describe("shiftPeriod", () => {
  it("steps a week view by 7 days either direction", () => {
    const start = new Date("2026-08-24T00:00:00Z");
    expect(formatDateParam(shiftPeriod("week", start, 1))).toBe("2026-08-31");
    expect(formatDateParam(shiftPeriod("week", start, -1))).toBe("2026-08-17");
  });

  it("steps a month view by a calendar month, crossing a year boundary", () => {
    const dec = new Date("2026-12-15T00:00:00Z");
    expect(formatDateParam(shiftPeriod("month", dec, 1))).toBe("2027-01-01");
    const jan = new Date("2027-01-10T00:00:00Z");
    expect(formatDateParam(shiftPeriod("month", jan, -1))).toBe("2026-12-01");
  });
});

describe("daysInRange", () => {
  it("counts every calendar day inclusive", () => {
    const days = daysInRange(weekRange(new Date("2026-08-27T00:00:00Z")));
    expect(days).toHaveLength(7);
    expect(formatDateParam(days[0]!)).toBe("2026-08-24");
    expect(formatDateParam(days[6]!)).toBe("2026-08-30");
  });
});

describe("parseDateParam / formatDateParam", () => {
  it("round-trips a valid date", () => {
    const fallback = new Date("2000-01-01T00:00:00Z");
    expect(formatDateParam(parseDateParam("2026-08-27", fallback))).toBe("2026-08-27");
  });

  it("falls back on anything malformed, missing, or absent — never throws", () => {
    const fallback = new Date("2000-01-01T00:00:00Z");
    for (const bad of [null, undefined, "", "not-a-date", "2026-13-40", "2026-02-29", "08/27/2026"]) {
      expect(parseDateParam(bad, fallback).getTime()).toBe(fallback.getTime());
    }
  });
});

describe("daySpan", () => {
  it("counts a single day as 1, inclusive of both ends", () => {
    expect(daySpan("2026-08-24", "2026-08-24")).toBe(1);
    expect(daySpan("2026-08-24", "2026-08-25")).toBe(2);
    expect(daySpan("2026-08-24", "2026-08-30")).toBe(7);
  });

  it("returns 0 rather than a negative or NaN on bad input", () => {
    expect(daySpan("not-a-date", "2026-08-24")).toBe(0);
  });
});


describe("Eastern calendar", () => {
  it("clips overnight and multiday records, excluding draft and exclusive-midnight endings", () => {
    const published = {
      startDateTime: "2026-12-01T03:00:00Z",
      endDateTime: "2026-12-02T05:00:00Z",
    };
    const range = {
      start: new Date("2026-11-30T00:00:00Z"),
      end: new Date("2026-12-02T00:00:00Z"),
    };
    const groups = groupPublishedByDay([{ id: "published", published }, { id: "draft" }], range, (item) => item.published);
    expect(groups.get("2026-11-30")).toMatchObject([{
      item: { id: "published" }, allDay: false,
      interval: { start: Date.parse(published.startDateTime), end: Date.parse("2026-12-01T05:00:00Z") },
    }]);
    expect(groups.get("2026-12-01")).toMatchObject([{ item: { id: "published" }, allDay: true }]);
    expect(groups.get("2026-12-02")).toEqual([]);
  });
});
