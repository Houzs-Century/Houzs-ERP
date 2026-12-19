import { describe, expect, test } from "vitest";
import type { Env } from "../../types";
import { HRIS_ATTENDANCE_URL, buildHrisRecords, hrisWindowStart, runHrisAttendancePush, type HrisSourceRow } from "./hr-hris-push";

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
    const { records, ambiguous } = buildHrisRecords([
      row({ company_id: 1, emp_no: "A001", clock_in_at: "2026-12-10 00:00:00+00" }),
      row({ company_id: 2, emp_no: "a001", clock_in_at: "2026-12-10 01:00:00+00" }),
      row({ company_id: 2, emp_no: "B002", clock_in_at: "2026-12-10 01:00:00+00" }),
    ]);
    expect(ambiguous).toEqual(["A001"]);
    expect(records.map((r) => r.employee_no)).toEqual(["B002"]);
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

describe("default address", () => {
  test("is the HRMS API, so the push still works once HRIS_ATTENDANCE_URL is unset (Houzs-HRMS #153)", () => {
    expect(HRIS_ATTENDANCE_URL).toBe("https://api.hrms.houzscentury.com/integrations/erp/attendance");
  });
});
