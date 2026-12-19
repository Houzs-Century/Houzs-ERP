import { describe, expect, it, vi } from "vitest";

const { postForm } = vi.hoisted(() => ({ postForm: vi.fn((_path: string, _form: FormData) => Promise.resolve({})) }));
vi.mock("../../api/client", () => ({ api: { postForm } }));
vi.mock("../../lib/imagePipeline", () => ({ prepareImageForUpload: (file: File) => Promise.resolve({ file }) }));

import { leaveDays, leaveDraftProblem, leaveGroups, leaveLabel, leaveSettingsLine, submitLeave, type LeaveOption } from "./leaveShared";

const opt = (value: string, label: string, group: string, over: Partial<LeaveOption>): LeaveOption => ({ value, label, group, kind: value, half: null, paid: true, claim: false, needsAttachment: false, ...over });
const ANNUAL = opt("ANNUAL_LEAVE", "Annual Leave", "Annual", {});
const ANNUAL_PM = opt("ANNUAL_LEAVE:PM", "Annual Leave - PM", "Annual", { kind: "ANNUAL_LEAVE", half: "PM" });
const MEDICAL = opt("MEDICAL_LEAVE", "Medical Leave", "Medical", { needsAttachment: true });
const DENTAL = opt("DENTAL_CLAIM", "Dental Claim Only", "Medical", { claim: true, needsAttachment: true });
const photo = new File(["x"], "mc.jpg", { type: "image/jpeg" });
const draft = (option: LeaveOption, over: Partial<Parameters<typeof leaveDraftProblem>[0]>) => ({ option, start: "2026-12-01", end: "2026-12-01", reason: "", amountRm: "", files: [], ...over });

describe("leave form", () => {
  it("counts days: a range, half a day, none for a claim", () => {
    expect(leaveDays({ startDate: "2026-12-01", endDate: "2026-12-03", half: null, claimAmountSen: null })).toBe(3);
    expect(leaveDays({ startDate: "2026-12-01", endDate: "2026-12-01", half: "AM", claimAmountSen: null })).toBe(0.5);
    expect(leaveDays({ startDate: "2026-12-01", endDate: "2026-12-01", half: null, claimAmountSen: 5000 })).toBe(0);
  });

  it("groups the picker in the order the server sends", () => {
    expect(leaveGroups([MEDICAL, DENTAL, ANNUAL, ANNUAL_PM]).map((g) => [g.group, g.options.length])).toEqual([["Medical", 2], ["Annual", 2]]);
  });

  it("labels an old request whose option the picker no longer lists", () => {
    expect(leaveLabel({ option: "ANNUAL_LEAVE:PM", leaveStatus: "ANNUAL_LEAVE", half: "PM" }, [])).toBe("Annual Leave - PM");
  });

  it("needs an attachment for medical leave and a claim, and an amount for a claim", () => {
    expect(leaveDraftProblem(draft(ANNUAL, {}))).toBeNull();
    expect(leaveDraftProblem(draft(MEDICAL, {}))).toMatch(/medical certificate/);
    expect(leaveDraftProblem(draft(MEDICAL, { files: [photo] }))).toBeNull();
    expect(leaveDraftProblem(draft(DENTAL, { files: [photo] }))).toMatch(/amount/);
    expect(leaveDraftProblem(draft(DENTAL, { files: [photo], amountRm: "120.50" }))).toBeNull();
  });

  it("sends a claim as one date with its amount in sen and its files", async () => {
    await submitLeave(draft(DENTAL, { files: [photo], amountRm: "120.50", end: "2026-12-09" }));
    const form = postForm.mock.calls[0][1];
    expect(postForm.mock.calls[0][0]).toBe("/api/attendance/leave");
    expect([form.get("leaveType"), form.get("startDate"), form.get("endDate"), form.get("amountSen")]).toEqual(["DENTAL_CLAIM", "2026-12-01", "2026-12-01", "12050"]);
    expect(form.getAll("files")).toHaveLength(1);
  });
});

describe("leave settings line for HR", () => {
  const info = (source: "hris" | "hris-stale" | "builtin", failure: string | null) => ({ source, failure, fetchedAt: null, notices: [] });
  it("says HRIS is the source when it answered", () => {
    expect(leaveSettingsLine(info("hris", null))).toEqual({ tone: "ok", text: expect.stringContaining("come from HRMS") });
  });
  it("says why the built-in list is in use", () => {
    expect(leaveSettingsLine(info("builtin", "not-configured"))).toEqual({ tone: "warn", text: expect.stringMatching(/no key set up.*built-in/) });
    expect(leaveSettingsLine(info("builtin", "unauthorized")).text).toMatch(/refused the key/);
  });
  it("says the list is the last one read when HRIS fails later", () => {
    expect(leaveSettingsLine(info("hris-stale", "timeout")).text).toMatch(/did not answer.*last leave types/);
  });
});
