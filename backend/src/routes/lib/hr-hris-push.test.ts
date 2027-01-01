import { describe, expect, test, vi } from "vitest";
import type { Env } from "../../types";
import { HRIS_LEAVE_TYPES_URL, fetchHrisLeaveSettings } from "./hr-leave-settings";
import { HRIS_ATTENDANCE_URL, buildHrisRecords, clockKey, hrisWindowStart, refusedClocks, runHrisAttendancePush, settleRefused, type HrisSourceRow } from "./hr-hris-push";

const mark = (at: string) => ({ at, source: "PHONE", lat: null, lng: null, accuracyM: null, geo: null, siteId: null, distanceM: null, photoKey: null });
const row = (over: Partial<HrisSourceRow>): HrisSourceRow => ({ company_id: 1, emp_no: "ZZ0001", clock_in_at: null, clock_out_at: null, segments: null, ...over });

describe("buildHrisRecords", () => {
  test("an open day is sent with clock_in only, with an offset", () => {
    const { records } = buildHrisRecords([row({ clock_in_at: "2026-12-10 00:59:00+00" })]);
    expect(records).toEqual([{ employee_no: "ZZ0001", clock_in: "2026-12-10T00:59:00.000Z" }]);
  });

  test("a closed day without segments is one record with both times", () => {
    const { records } = buildHrisRecords([row({ emp_no: " zz0002 ", clock_in_at: "2026-12-10 00:00:00+00", clock_out_at: "2026-12-10 09:30:00+00" })]);
    expect(records).toEqual([{ employee_no: "ZZ0002", clock_in: "2026-12-10T00:00:00.000Z", clock_out: "2026-12-10T09:30:00.000Z" }]);
  });

  test("each clock pair of the day is its own record, the open one without clock_out", () => {
    const segments = [
      { in: mark("2026-12-10T00:00:00.000Z"), out: mark("2026-12-10T04:00:00.000Z") },
      { in: mark("2026-12-10T05:00:00.000Z"), out: null },
    ];
    const { records } = buildHrisRecords([row({ clock_in_at: "2026-12-10 00:00:00+00", segments })]);
    expect(records).toEqual([
      { employee_no: "ZZ0001", clock_in: "2026-12-10T00:00:00.000Z", clock_out: "2026-12-10T04:00:00.000Z" },
      { employee_no: "ZZ0001", clock_in: "2026-12-10T05:00:00.000Z" },
    ]);
  });

  test("an employee number used in two companies is left out and reported", () => {
    const { records, ambiguous, shared } = buildHrisRecords([
      row({ company_id: 1, emp_no: "A001", clock_in_at: "2026-12-10 00:00:00+00" }),
      row({ company_id: 2, emp_no: "a001", clock_in_at: "2026-12-10 01:00:00+00" }),
      row({ company_id: 2, emp_no: "B002", clock_in_at: "2026-12-10 01:00:00+00" }),
    ]);
    expect(ambiguous).toEqual(["A001"]);
    expect(records.map((r) => r.employee_no)).toEqual(["B002"]);
    expect(shared.map(clockKey)).toEqual(["A001|2026-12-10T00:00:00.000Z", "A001|2026-12-10T01:00:00.000Z"]);
  });

  test("a row with no clock-in sends nothing", () => {
    expect(buildHrisRecords([row({})]).records).toEqual([]);
  });
});

describe("hrisWindowStart", () => {
  test("counts back in Malaysia days, so 17:00 UTC is already the next day", () => {
    expect(hrisWindowStart(new Date("2026-12-10T15:59:00Z"))).toBe("2026-12-08");
    expect(hrisWindowStart(new Date("2026-12-10T16:01:00Z"))).toBe("2026-12-09");
  });
});

describe("runHrisAttendancePush", () => {
  test("without a key of 32 characters nothing is read or sent", async () => {
    let calls = 0;
    const fetchFn: typeof fetch = () => {
      calls += 1;
      return Promise.resolve(new Response("{}"));
    };
    for (const key of [undefined, "", "short"]) {
      const r = await runHrisAttendancePush({ HRIS_ATTENDANCE_KEY: key } as Env, new Date("2026-12-10T00:00:00Z"), fetchFn);
      expect(r.state).toBe("off");
    }
    expect(calls).toBe(0);
  });
});

describe("where the HR system is called", () => {
  test("both built-in addresses are the renamed HR system, not the old one that is being taken down", () => {
    expect([HRIS_ATTENDANCE_URL, HRIS_LEAVE_TYPES_URL].map((u) => new URL(u).host)).toEqual(["api.hrms.houzscentury.com", "api.hrms.houzscentury.com"]);
  });

  test("an address set on the Worker wins over the built-in one", async () => {
    const asked = async (over: Partial<Env>) => {
      const f = vi.fn((_url: string) => Promise.resolve(new Response("{}", { status: 503 })));
      await fetchHrisLeaveSettings({ HRIS_SETTINGS_KEY: "k".repeat(32), ...over } as Env, f as unknown as typeof fetch).catch(() => undefined);
      return f.mock.calls.map((c) => c[0]);
    };
    expect(await asked({})).toEqual([HRIS_LEAVE_TYPES_URL]);
    expect(await asked({ HRIS_SETTINGS_URL: " https://zztest.invalid/leave " })).toEqual(["https://zztest.invalid/leave"]);
  });
});

describe("the clock records HR refuses", () => {
  const batch = [
    { employee_no: "ZZ0001", clock_in: "2026-12-30T01:00:00.000Z" },
    { employee_no: "ZZ0002", clock_in: "2026-12-30T01:05:00.000Z" },
  ];

  test("each one is kept with the staff number, the clock-in and the reason", () => {
    expect(refusedClocks(batch, [{ index: 1, employee_no: "ZZ0002", reason: "no such employee" }])).toEqual([
      { key: "ZZ0002|2026-12-30T01:05:00.000Z", reason: "no such employee" },
    ]);
    expect(refusedClocks(batch, undefined)).toEqual([]);
  });

  test("one that is taken later, or whose clock time was corrected, is settled; an older one waits for a person", () => {
    const [a, b] = batch.map(clockKey) as [string, string];
    const corrected = "ZZ0003|2026-12-30T02:00:00.000Z";
    const old = "ZZ0004|2026-12-20T02:00:00.000Z";
    expect(settleRefused([a, b, corrected, old, "ZZ0005"], {
      sentKeys: new Set([a, b]), refusedKeys: new Set([b]), coveredFrom: "2026-12-29T16:00:00.000Z",
    })).toEqual({ taken: [a], gone: [corrected] });
  });
});
