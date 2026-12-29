import { describe, expect, it } from "vitest";
import { LEAVE_TYPES, PAID_LEAVE_STATUSES } from "../../scm/shared/hr-attendance";
import { LEAVE_OPTIONS, claimPayrollPeriod, eachDate, leaveFilesRefusal, leaveOptionLabel, parseLeaveRequest } from "./hr-leave";

const option = (value: string) => {
  const o = LEAVE_OPTIONS.find((x) => x.value === value);
  if (!o) throw new Error(`no option ${value}`);
  return o;
};

describe("LEAVE_TYPES", () => {
  it("is the HRIS leave_types list: same names, same order, same paid rule", () => {
    expect(LEAVE_TYPES.map((t) => [t.label, t.paid])).toEqual([
      ["Annual Leave", true],
      ["Medical Leave", true],
      ["Hospitalisation Leave", true],
      ["Compassionate Leave", true],
      ["Birthday Leave", true],
      ["Emergency Leave", true],
      ["Marriage Leave", true],
      ["Maternity Leave", true],
      ["Paternity Leave", true],
      ["Unpaid Leave", false],
      ["Off-in-lieu (replacement)", true],
    ]);
  });

  it("keeps the three values already stored on leave requests and attendance", () => {
    const values = LEAVE_TYPES.map((t) => t.value as string);
    for (const v of ["ANNUAL_LEAVE", "MEDICAL_LEAVE", "UNPAID_LEAVE"]) expect(values).toContain(v);
  });

  it("prices every paid type as paid leave and unpaid leave as not", () => {
    expect(PAID_LEAVE_STATUSES).toContain("EMERGENCY_LEAVE");
    expect(PAID_LEAVE_STATUSES).toContain("OFF_IN_LIEU");
    expect(PAID_LEAVE_STATUSES).not.toContain("UNPAID_LEAVE");
  });
});

describe("LEAVE_OPTIONS", () => {
  it("lists the picker in the owner's groups, half days only where asked", () => {
    const byGroup = (g: string) => LEAVE_OPTIONS.filter((o) => o.group === g).map((o) => o.label);
    expect(byGroup("Medical")).toEqual(["Medical Leave", "Medical Claim Only", "Dental Claim Only"]);
    expect(byGroup("Annual")).toEqual(["Annual Leave", "Annual Leave - AM", "Annual Leave - PM", "Emergency Leave", "Emergency Leave - AM", "Emergency Leave - PM"]);
    expect(byGroup("Unpaid")).toEqual(["Unpaid Leave", "Unpaid Leave - AM", "Unpaid Leave - PM"]);
    expect(byGroup("Other")).toEqual(["Hospitalisation Leave", "Compassionate Leave", "Birthday Leave", "Marriage Leave", "Maternity Leave", "Paternity Leave", "Off-in-lieu (replacement)"]);
    expect(LEAVE_OPTIONS).toHaveLength(19);
  });

  it("needs an attachment for the three medical choices only", () => {
    expect(LEAVE_OPTIONS.filter((o) => o.needsAttachment).map((o) => o.value)).toEqual(["MEDICAL_LEAVE", "MEDICAL_CLAIM", "DENTAL_CLAIM"]);
  });

  it("labels a stored request by its type and half", () => {
    expect(leaveOptionLabel("EMERGENCY_LEAVE", "PM")).toBe("Emergency Leave - PM");
    expect(leaveOptionLabel("DENTAL_CLAIM", null)).toBe("Dental Claim Only");
  });
});

describe("parseLeaveRequest", () => {
  it("expands a multi-day range inclusively", () => {
    const r = parseLeaveRequest(LEAVE_OPTIONS, "ANNUAL_LEAVE", "2026-11-23", "2026-11-25", null);
    expect(r).toMatchObject({ ok: true, leaveStatus: "ANNUAL_LEAVE", half: null, days: ["2026-11-23", "2026-11-24", "2026-11-25"], claimAmountSen: null });
  });

  it("crosses a month boundary", () => {
    const r = parseLeaveRequest(LEAVE_OPTIONS, "ANNUAL_LEAVE", "2026-11-29", "2026-12-02", null);
    expect(r.ok && r.days).toEqual(["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]);
  });

  it("takes a half day on one date only", () => {
    expect(parseLeaveRequest(LEAVE_OPTIONS, "UNPAID_LEAVE:AM", "2026-11-23", "2026-11-23", null)).toMatchObject({ ok: true, leaveStatus: "UNPAID_LEAVE", half: "AM" });
    expect(parseLeaveRequest(LEAVE_OPTIONS, "ANNUAL_LEAVE:PM", "2026-11-23", "2026-11-24", null).ok).toBe(false);
    expect(parseLeaveRequest(LEAVE_OPTIONS, "MEDICAL_LEAVE:AM", "2026-11-23", "2026-11-23", null).ok).toBe(false);
  });

  it("takes a claim with a whole-sen amount on one date", () => {
    expect(parseLeaveRequest(LEAVE_OPTIONS, "MEDICAL_CLAIM", "2026-11-23", "2026-11-23", 8550)).toMatchObject({ ok: true, leaveStatus: "MEDICAL_CLAIM", claimAmountSen: 8550 });
    expect(parseLeaveRequest(LEAVE_OPTIONS, "DENTAL_CLAIM", "2026-11-23", "2026-11-23", null).ok).toBe(false);
    expect(parseLeaveRequest(LEAVE_OPTIONS, "DENTAL_CLAIM", "2026-11-23", "2026-11-23", 0).ok).toBe(false);
    expect(parseLeaveRequest(LEAVE_OPTIONS, "DENTAL_CLAIM", "2026-11-23", "2026-11-24", 5000).ok).toBe(false);
  });

  it("ignores an amount sent with a leave", () => {
    expect(parseLeaveRequest(LEAVE_OPTIONS, "ANNUAL_LEAVE", "2026-11-23", "2026-11-23", 5000)).toMatchObject({ ok: true, claimAmountSen: null });
  });

  it("rejects an unknown type, a reversed range and an over-long range", () => {
    expect(parseLeaveRequest(LEAVE_OPTIONS, "PRESENT", "2026-11-23", "2026-11-23", null).ok).toBe(false);
    expect(parseLeaveRequest(LEAVE_OPTIONS, "ANNUAL_LEAVE", "2026-11-25", "2026-11-23", null).ok).toBe(false);
    expect(parseLeaveRequest(LEAVE_OPTIONS, "UNPAID_LEAVE", "2026-01-01", "2026-12-31", null).ok).toBe(false);
    expect(parseLeaveRequest(LEAVE_OPTIONS, "MATERNITY_LEAVE", "2026-01-01", "2026-04-08", null).ok).toBe(true);
  });
});

describe("leaveFilesRefusal", () => {
  const photo = { type: "image/jpeg", size: 400_000 };

  it("refuses a medical leave or a claim with no attachment", () => {
    expect(leaveFilesRefusal(option("MEDICAL_LEAVE"), [])).toMatch(/medical certificate/);
    expect(leaveFilesRefusal(option("DENTAL_CLAIM"), [])).toMatch(/receipt/);
    expect(leaveFilesRefusal(option("MEDICAL_LEAVE"), [photo])).toBeNull();
  });

  it("lets other leave go without one", () => {
    expect(leaveFilesRefusal(option("ANNUAL_LEAVE:AM"), [])).toBeNull();
  });

  it("refuses a wrong type, an oversized file and too many files", () => {
    expect(leaveFilesRefusal(option("ANNUAL_LEAVE"), [{ type: "text/html", size: 10 }])).not.toBeNull();
    expect(leaveFilesRefusal(option("ANNUAL_LEAVE"), [{ type: "application/pdf", size: 6 * 1024 * 1024 }])).not.toBeNull();
    expect(leaveFilesRefusal(option("ANNUAL_LEAVE"), Array.from({ length: 6 }, () => photo))).not.toBeNull();
  });
});

describe("claimPayrollPeriod", () => {
  it("pays in the approval month", () => {
    expect(claimPayrollPeriod("2026-12-17", new Set(), null)).toBe("2026-12");
  });

  it("moves past months whose payslip is already approved or paid", () => {
    expect(claimPayrollPeriod("2026-12-17", new Set(["2026-12"]), "2026-03")).toBe("2027-01");
    expect(claimPayrollPeriod("2026-11-30", new Set(["2026-11", "2026-12"]), null)).toBe("2027-01");
  });

  it("waits for the first payroll month of someone who joined after the cycle ended", () => {
    expect(claimPayrollPeriod("2026-12-29", new Set(), "2027-01")).toBe("2027-01");
  });
});

describe("eachDate", () => {
  it("is inclusive at both ends", () => {
    expect(eachDate("2026-11-23", "2026-11-23")).toEqual(["2026-11-23"]);
  });
});
