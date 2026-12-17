import { describe, expect, test } from "vitest";
import { DEFAULT_PAY_RULES } from "../../scm/shared/hr-pay-rules";
import { toAttendanceRules } from "../../scm/shared/hr-attendance";
import { asDate, attendanceView, correctionTimes, forgottenCutoff, isForgottenOpenPunch, planPunch, punchDayState, punchPhotoKey, punchGateRefusal, type AttendanceRow } from "./hr-attendance-view";

const rules = toAttendanceRules(DEFAULT_PAY_RULES);
const at = (myt: string) => new Date(`${myt}+08:00`).toISOString();
const row = (over: Partial<AttendanceRow>): AttendanceRow => ({
  id: 1, employee_id: 7, work_date: "2026-10-22", status: "PRESENT", half_leave_status: null, half_leave_period: null,
  clock_in_at: null, clock_out_at: null, in_source: "PHONE", out_source: "PHONE",
  in_lat: null, in_lng: null, in_accuracy_m: null, in_geo: "IN", in_site_id: 3, in_distance_m: 40, in_photo_key: "k",
  out_lat: null, out_lng: null, out_accuracy_m: null, out_geo: null, out_site_id: null, out_distance_m: null, out_photo_key: null,
  notes: null, segments: null, ...over,
});
const sites = new Map([[3, "KL WAREHOUSE"]]);

describe("asDate", () => {
  test("reads Postgres text with a bare +08 offset and ISO alike", () => {
    expect(asDate("2026-10-22 08:01:00.12+08").toISOString()).toBe("2026-10-22T00:01:00.120Z");
    expect(asDate("2026-10-22T00:01:00.000Z").toISOString()).toBe("2026-10-22T00:01:00.000Z");
  });
});

describe("attendanceView", () => {
  test("a normal day: 08:05 to 18:00 is on time, 9h regular, no OT", () => {
    const v = attendanceView(row({ clock_in_at: at("2026-10-22T08:05:00"), clock_out_at: at("2026-10-22T18:00:00") }), rules, sites, new Date(), false);
    expect(v.in?.clock).toBe("08:05");
    expect(v.in?.siteName).toBe("KL WAREHOUSE");
    expect(v.out?.clock).toBe("18:00");
    expect(v).toMatchObject({ open: false, lateMin: 0, regularMin: 540, otMin: 0, shortfallMin: 0 });
  });

  test("late past the grace counts from 08:00; OT in whole 15-minute blocks after 18:00", () => {
    const v = attendanceView(row({ clock_in_at: at("2026-10-22T08:20:00"), clock_out_at: at("2026-10-22T19:44:00") }), rules, sites, new Date(), false);
    expect(v.lateMin).toBe(20);
    expect(v.otMin).toBe(90);
  });

  test("a clock-out after midnight belongs to the day it started and reads +1", () => {
    const v = attendanceView(row({ clock_in_at: at("2026-10-22T08:00:00"), clock_out_at: at("2026-10-23T01:10:00") }), rules, sites, new Date(), false);
    expect(v.out?.clock).toBe("01:10 (+1)");
    expect(v.otMin).toBe(7 * 60);
  });

  test("an open day shows hours so far and no OT or shortfall yet", () => {
    const v = attendanceView(row({ clock_in_at: at("2026-10-22T08:00:00") }), rules, sites, new Date(at("2026-10-22T10:30:00")), false);
    expect(v).toMatchObject({ open: true, otMin: 0, shortfallMin: 0, spanMin: 150, regularMin: 150 });
  });

  test("a leave day with no punch has no times", () => {
    const v = attendanceView(row({ status: "MEDICAL_LEAVE" }), rules, sites, new Date(), false);
    expect(v).toMatchObject({ in: null, out: null, open: false, spanMin: null, lateMin: 0 });
  });
});

describe("planPunch", () => {
  const today = (o: Partial<{ clock_in_at: string | null; clock_out_at: string | null }>) => ({ id: 5, work_date: "2026-10-22", clock_in_at: null, clock_out_at: null, ...o });
  test("clock in: new day inserts, a second tap is a no-op, a closed day reopens", () => {
    expect(planPunch("CLOCK_IN", null, null)).toEqual({ kind: "insert" });
    expect(planPunch("CLOCK_IN", today({}), null)).toEqual({ kind: "stamp-in", rowId: 5 });
    expect(planPunch("CLOCK_IN", today({ clock_in_at: at("2026-10-22T08:00:00") }), { id: 5 })).toEqual({ kind: "already-in", rowId: 5 });
    expect(planPunch("CLOCK_IN", today({ clock_in_at: at("2026-10-22T08:00:00"), clock_out_at: at("2026-10-22T18:02:00") }), null)).toEqual({ kind: "reopen", rowId: 5 });
  });
  test("clock out closes the open punch even from yesterday; nothing open is refused", () => {
    expect(planPunch("CLOCK_OUT", null, { id: 4 })).toEqual({ kind: "stamp-out", rowId: 4 });
    expect(planPunch("CLOCK_OUT", null, null)).toEqual({ kind: "no-open-punch" });
    expect(planPunch("CLOCK_OUT", today({ clock_in_at: at("2026-10-22T08:00:00"), clock_out_at: at("2026-10-22T18:00:00") }), null).kind).toBe("already-out");
  });
});

describe("forgotten clock-out", () => {
  test("an open punch is live until 03:00 the next morning, then forgotten", () => {
    const inAt = new Date(at("2026-10-22T08:00:00"));
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-10-22T23:30:00")), false)).toBe(false);
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-10-23T02:59:00")), false)).toBe(false);
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-10-23T03:00:00")), false)).toBe(true);
  });
  test("a crew out since before dawn can still clock out late that night", () => {
    const inAt = new Date(at("2026-12-17T04:57:00"));
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-12-17T22:21:00")), false)).toBe(false);
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-12-18T01:30:00")), false)).toBe(false);
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-12-18T03:00:00")), false)).toBe(true);
  });
  test("a crew on a trip that day stays live for 24 hours after the clock-in", () => {
    const inAt = new Date(at("2026-12-17T04:57:00"));
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-12-18T04:30:00")), false)).toBe(true);
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-12-18T04:30:00")), true)).toBe(false);
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-12-18T04:56:00")), true)).toBe(false);
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-12-18T04:58:00")), true)).toBe(true);
  });
  test("being on a trip never shortens the plain limit", () => {
    const inAt = new Date(at("2026-10-22T00:30:00"));
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-10-23T02:30:00")), false)).toBe(false);
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-10-23T02:30:00")), true)).toBe(false);
  });
  test("a night clock-in keeps its 16 hours past 03:00", () => {
    const inAt = new Date(at("2026-10-22T20:00:00"));
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-10-23T11:59:00")), false)).toBe(false);
    expect(isForgottenOpenPunch(inAt, new Date(at("2026-10-23T12:01:00")), false)).toBe(true);
  });
  test("yesterday's forgotten punch is never the live shift at the next morning's clock-in", () => {
    expect(isForgottenOpenPunch(new Date(at("2026-10-22T08:30:00")), new Date(at("2026-10-23T03:22:00")), false)).toBe(true);
  });
  test("a forgotten punch stays open: no clock-out time is filled in, and it is not the live shift", () => {
    const v = attendanceView(row({ clock_in_at: at("2026-10-22T08:20:00") }), rules, sites, new Date(at("2026-10-23T09:00:00")), false);
    expect(v.out).toBeNull();
    expect(v).toMatchObject({ open: false, forgotOut: true, lateMin: 20, regularMin: 0, otMin: 0, shortfallMin: 0, spanMin: null });
  });
  test("the same punch before the cutoff is the live shift", () => {
    const v = attendanceView(row({ clock_in_at: at("2026-10-22T08:20:00") }), rules, sites, new Date(at("2026-10-22T20:00:00")), false);
    expect(v).toMatchObject({ open: true, forgotOut: false });
  });
  test("day state: a real clock-out closes it, an old auto clock-out still reads forgotten", () => {
    const inAt = at("2026-10-22T08:00:00");
    const later = new Date(at("2026-10-24T08:00:00"));
    expect(punchDayState({ clock_in_at: null, clock_out_at: null, out_source: null }, later, false)).toBe("none");
    expect(punchDayState({ clock_in_at: inAt, clock_out_at: null, out_source: null }, new Date(at("2026-10-22T12:00:00")), false)).toBe("open");
    expect(punchDayState({ clock_in_at: inAt, clock_out_at: null, out_source: null }, later, false)).toBe("forgotten");
    expect(punchDayState({ clock_in_at: inAt, clock_out_at: at("2026-10-22T18:00:00"), out_source: "AUTO" }, later, false)).toBe("forgotten");
    expect(punchDayState({ clock_in_at: inAt, clock_out_at: at("2026-10-22T18:00:00"), out_source: "MANUAL" }, later, false)).toBe("closed");
  });
  test("the view carries the shift end, where overtime starts counting", () => {
    const v = attendanceView(row({ clock_in_at: at("2026-10-22T08:00:00"), clock_out_at: at("2026-10-22T19:30:00") }), rules, sites, new Date(), false);
    expect(v.shiftEndMin).toBe(rules.endMin);
  });
  test("the cutoff is the start of the day still open before 03:00, else 16 hours before now", () => {
    expect(forgottenCutoff(new Date(at("2026-10-23T00:00:00"))).toISOString()).toBe(new Date(at("2026-10-22T00:00:00")).toISOString());
    expect(forgottenCutoff(new Date(at("2026-10-23T02:59:00"))).toISOString()).toBe(new Date(at("2026-10-22T00:00:00")).toISOString());
    expect(forgottenCutoff(new Date(at("2026-10-23T03:00:00"))).toISOString()).toBe(new Date(at("2026-10-22T11:00:00")).toISOString());
    expect(forgottenCutoff(new Date(at("2026-10-23T20:00:00"))).toISOString()).toBe(new Date(at("2026-10-23T00:00:00")).toISOString());
  });
});

describe("punchPhotoKey", () => {
  const mark = (photoKey: string | null) => ({ at: at("2026-10-22T08:00:00"), source: "PHONE", lat: null, lng: null, accuracyM: null, geo: "IN", siteId: 3, distanceM: 5, photoKey });
  const two = { in_photo_key: "in1", out_photo_key: "out2", segments: [{ in: mark("in1"), out: mark("out1") }, { in: mark("in2"), out: mark("out2") }] };
  test("each clock pair has its own photos", () => {
    expect(punchPhotoKey(two, "in", 1)).toBe("in2");
    expect(punchPhotoKey(two, "out", 0)).toBe("out1");
    expect(punchPhotoKey(two, "in", 3)).toBeNull();
  });
  test("no pair asked, or a day stored before clock pairs, reads the day's summary photos", () => {
    expect(punchPhotoKey(two, "out", null)).toBe("out2");
    expect(punchPhotoKey({ in_photo_key: "a", out_photo_key: "b", segments: null }, "in", 0)).toBe("a");
  });
});

describe("punchGateRefusal", () => {
  const inSite = { geo: "IN" as const, siteName: "KL WAREHOUSE", distanceM: 40 };
  const offSite = { geo: "OUT" as const, siteName: "KL WAREHOUSE", distanceM: 850 };
  const noGps = { geo: "NONE" as const, siteName: null, distanceM: null };
  const bothOff = { requireSelfie: false, requireOnSite: false };

  test("no gate on: a punch always passes, with or without a photo / location", () => {
    expect(punchGateRefusal(bothOff, "insert", false, noGps)).toBeNull();
    expect(punchGateRefusal(bothOff, "stamp-out", true, inSite)).toBeNull();
  });

  test("require a photo: a recording punch without one is refused, with one passes", () => {
    const g = { requireSelfie: true, requireOnSite: false };
    expect(punchGateRefusal(g, "insert", false, inSite)?.error).toBe("photo_required");
    expect(punchGateRefusal(g, "stamp-in", false, inSite)?.error).toBe("photo_required");
    expect(punchGateRefusal(g, "stamp-out", false, inSite)?.error).toBe("photo_required");
    expect(punchGateRefusal(g, "reopen", false, inSite)?.error).toBe("photo_required");
    expect(punchGateRefusal(g, "insert", true, inSite)).toBeNull();
  });

  test("require on site: off-site is refused with the distance, on site passes, no GPS asks for location", () => {
    const g = { requireSelfie: false, requireOnSite: true };
    expect(punchGateRefusal(g, "insert", true, inSite)).toBeNull();
    const far = punchGateRefusal(g, "insert", true, offSite);
    expect(far?.error).toBe("off_site");
    expect(far?.message).toContain("KL WAREHOUSE");
    expect(punchGateRefusal(g, "reopen", true, offSite)?.error).toBe("off_site");
    expect(punchGateRefusal(g, "stamp-out", true, noGps)?.message).toContain("location");
  });

  test("a re-tap (already-in) and planPunch's own refusals are never gated", () => {
    const g = { requireSelfie: true, requireOnSite: true };
    expect(punchGateRefusal(g, "already-in", false, noGps)).toBeNull();
    expect(punchGateRefusal(g, "already-out", false, noGps)).toBeNull();
    expect(punchGateRefusal(g, "no-open-punch", false, noGps)).toBeNull();
  });
});

describe("correctionTimes", () => {
  test("HH:MM on the work date; an earlier clock-out is the next morning", () => {
    expect(correctionTimes("2026-10-22", "08:00", "17:30")).toEqual({ ok: true, inMin: 480, outMin: 1050 });
    expect(correctionTimes("2026-10-22", "20:00", "02:15")).toEqual({ ok: true, inMin: 1200, outMin: 1575 });
    expect(correctionTimes("2026-10-22", "", "")).toEqual({ ok: true, inMin: null, outMin: null });
  });
  test("bad shapes are refused", () => {
    expect(correctionTimes("2026-10-22", "8.00", "")).toMatchObject({ ok: false });
    expect(correctionTimes("2026-10-22", "", "18:00")).toMatchObject({ ok: false, message: "A clock-out needs a clock-in." });
  });
});
