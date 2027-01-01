import { describe, expect, it } from "vitest";
import type { DB } from "../db/client";
import { gpsQuiet, readServices } from "./systemHealthServices";
import { workingDay } from "../services/workingDay";

const at = (iso: string) => Date.parse(iso);
const quiet = (newest: string | null, now: string, holiday = false) =>
  gpsQuiet(newest === null ? null : new Date(at(newest)).toISOString(), workingDay(at(now), holiday), at(now));

describe("no lorry position for 4 working hours", () => {
  it("is flagged on a working day, and still at night after a silent afternoon", () => {
    expect(quiet("2026-12-29T08:55:00+08:00", "2026-12-29T13:00:00+08:00")).toBe(true);
    expect(quiet("2026-12-29T13:00:00+08:00", "2026-12-29T23:00:00+08:00")).toBe(true);
    expect(quiet(null, "2026-12-29T13:00:00+08:00")).toBe(true);
  });

  it("is not flagged while positions come, before 13:00, at the weekend or on a holiday", () => {
    expect(quiet("2026-12-29T10:00:00+08:00", "2026-12-29T13:00:00+08:00")).toBe(false);
    expect(quiet("2026-12-28T17:00:00+08:00", "2026-12-29T12:59:00+08:00")).toBe(false);
    expect(quiet("2026-12-25T10:00:00+08:00", "2026-12-27T15:00:00+08:00")).toBe(false);
    expect(quiet("2026-12-28T10:00:00+08:00", "2026-12-29T15:00:00+08:00", true)).toBe(false);
  });
});

describe("a service without its settings", () => {
  const NOW = at("2027-01-02T20:00:00+08:00");
  const read = async (last: { success: string | null; failure: string | null }, env: Parameters<typeof readServices>[1], position: string | null = null) => {
    const row = { last_success_at: last.success, last_failure_at: last.failure, last_error: null, attempts_24h: 0, failures_24h: 0 };
    const db = { get: async () => row, execute: async () => (position ? [{ recorded_at: position }] : []) } as unknown as DB;
    return Object.fromEntries((await readServices(db, env, NOW)).map((r) => [r.key, r]));
  };
  const APNS = { APNS_TEAM_ID: "a", APNS_KEY_ID: "b", APNS_PRIVATE_KEY: "c" };

  it("reads Not set up when it was never used, and a warning with the reason when only part is there or it worked before", async () => {
    const never = await read({ success: null, failure: null }, { ITRACK_ACCOUNT: "a" });
    expect(never.push).toMatchObject({ status: "not_set_up", note: "Not set up" });
    expect(never.gps_velocity).toMatchObject({ status: "not_set_up" });
    expect(never.gps_itrack).toMatchObject({ status: "warning", failures_24h: null, note: "Only partly set up: some settings are missing" });
    expect((await read({ success: null, failure: null }, { APNS_TEAM_ID: "a" })).push).toMatchObject({ status: "warning", failures_24h: null });
    expect((await read({ success: "2026-12-01T00:00:00Z", failure: null }, {})).push).toMatchObject({ status: "warning", note: "It worked before, but its settings are now missing" });
    expect((await read({ success: null, failure: null }, APNS)).push).toMatchObject({ status: "ok", note: "idle" });
  });

  it("lorry GPS that sent positions before and lost its settings is a warning, not Not set up", async () => {
    const lost = await read({ success: null, failure: null }, {}, "2026-12-20T04:00:00Z");
    expect(lost.gps_velocity).toMatchObject({ status: "warning", note: "It worked before, but its settings are now missing" });
    expect(lost.gps_itrack).toMatchObject({ status: "warning" });
  });

  it("is not red for a failure from before the lights, and is for a newer one", async () => {
    expect((await read({ success: null, failure: "2026-07-10T00:00:00Z" }, APNS)).email).toMatchObject({ status: "ok" });
    expect((await read({ success: null, failure: "2027-01-02T00:00:00Z" }, APNS)).email).toMatchObject({ status: "critical" });
  });
});
