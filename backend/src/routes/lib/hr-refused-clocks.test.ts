import { describe, expect, it } from "vitest";
import { refusedClockOf, refusedClockReason } from "./hr-refused-clocks";

const NOW = new Date("2026-12-20T04:00:00Z");
const row = (item_key: string, reason: string) => ({ id: "x", item_key, reason, name: "Test Person" });

describe("clock records Houzs HR refused", () => {
  it("a fresh one corrected here is sent again; an old one is entered in Houzs HR too", () => {
    const fresh = refusedClockOf(row("T001|2026-12-19T01:00:00.000Z", "a shift cannot be longer than 16 hours"), NOW);
    expect(fresh).toMatchObject({ empNo: "T001", workDate: "2026-12-19", why: "The shift is longer than 16 hours, so Houzs HR did not take it." });
    expect(fresh.next).toBe("Ask when they left and correct the clock-out of that day. It is then sent again by itself and this line goes away.");
    expect(refusedClockOf(row("T001|2026-12-10T01:00:00.000Z", "a shift cannot be longer than 16 hours"), NOW).next).toContain("enter it in Houzs HR too");
  });
  it("the day is the Malaysia day, and a record without a time still shows", () => {
    expect(refusedClockOf(row("T001|2026-12-18T23:00:00.000Z", "x"), NOW).workDate).toBe("2026-12-19");
    expect(refusedClockOf(row("T001", "x"), NOW)).toMatchObject({ empNo: "T001", clockIn: null, workDate: null });
  });
  it.each([
    ["this employee had left or is archived", "shows this person as left"],
    ["no employee with this number in HRMS", "nobody with this staff number"],
    ["no employee with this number in this company in HRMS", "belongs to another company"],
    ["this number belongs to another company in HRMS", "belongs to another company"],
    ["This staff number is used in more than one company, so HR cannot tell whose clock record it is", "Two companies use the same"],
    ["HRMS already has a different clock-out for this shift", "another clock-out time"],
    ["it overlaps a record HRMS already has", "already has a record"],
    ["another record for this day is still open", "no clock-out"],
    ["clock_in is more than 62 days old", "too old"],
    ["something new", "could not save"],
  ])("%s", (raw, why) => { expect(refusedClockReason(raw, true).why).toContain(why); });
});
