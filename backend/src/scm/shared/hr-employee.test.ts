import { describe, expect, test } from "vitest";
import { emptyEmployeeInput, employedOn, employeeInputProblem, nextEmpNo, parseEmployeeInput } from "./hr-employee";

const TODAY = "2026-10-21";
const valid = () => ({ ...emptyEmployeeInput(TODAY), empNo: "EMP-001", name: "Ali bin Abu" });

describe("employedOn", () => {
  test("a leaver is employed through the termination date and not after it", () => {
    expect(employedOn("ACTIVE", null, "2026-10-21")).toBe(true);
    expect(employedOn("RESIGNED", "2026-10-21", "2026-10-20")).toBe(true);
    expect(employedOn("RESIGNED", "2026-10-21", "2026-10-21")).toBe(true);
    expect(employedOn("RESIGNED", "2026-10-21", "2026-10-22")).toBe(false);
    expect(employedOn("RESIGNED", null, "2026-10-21")).toBe(false);
    expect(employedOn("INACTIVE", null, "2026-10-21")).toBe(false);
  });
});

describe("nextEmpNo", () => {
  test("staff and outsourced run separate series from the highest existing number", () => {
    const existing = ["EMP-001", "EMP-007", "OSC-002", "DRIVER-A", null];
    expect(nextEmpNo(existing, false)).toBe("EMP-008");
    expect(nextEmpNo(existing, true)).toBe("OSC-003");
    expect(nextEmpNo([], false)).toBe("EMP-001");
  });
});

describe("parseEmployeeInput", () => {
  test("trims, upper-cases the Emp No and falls back to the defaults", () => {
    const e = parseEmployeeInput({ empNo: " emp-002 ", name: "  Siti  " }, TODAY);
    expect(e.empNo).toBe("EMP-002");
    expect(e.name).toBe("Siti");
    expect(e.workingDaysPerMonth).toBe(26);
    expect(e.paymentMethod).toBe("TRANSFER");
    expect(e.status).toBe("ACTIVE");
  });

  test("cash clears the bank fields and PCB off clears the tax declaration", () => {
    const e = parseEmployeeInput(
      { empNo: "EMP-1", name: "A", paymentMethod: "CASH", bankName: "Maybank", bankAccount: "123", pcbEnabled: false, taxResidency: "RESIDENT", taxChildReliefSen: 200000 },
      TODAY,
    );
    expect(e.bankName).toBe("");
    expect(e.bankAccount).toBe("");
    expect(e.taxResidency).toBeNull();
    expect(e.taxChildReliefSen).toBeNull();
  });

  test("the year to date paid outside the ERP goes with PCB and with its month", () => {
    const ytd = { taxYtdThrough: "2026-11", taxYtdWagesSen: 4500000, taxYtdEpfSen: 495000, taxYtdPcbSen: 0, taxYtdReliefSen: "" };
    const kept = parseEmployeeInput({ ...valid(), pcbEnabled: true, ...ytd }, TODAY);
    expect(kept).toMatchObject({ taxYtdThrough: "2026-11", taxYtdWagesSen: 4500000, taxYtdEpfSen: 495000, taxYtdPcbSen: 0, taxYtdReliefSen: null });
    expect(employeeInputProblem(kept)).toBeNull();
    expect(parseEmployeeInput({ ...valid(), pcbEnabled: false, ...ytd }, TODAY)).toMatchObject({ taxYtdThrough: null, taxYtdWagesSen: null, taxYtdPcbSen: null });
    expect(parseEmployeeInput({ ...valid(), pcbEnabled: true, ...ytd, taxYtdThrough: "" }, TODAY)).toMatchObject({ taxYtdThrough: null, taxYtdWagesSen: null });
  });

  test("a year to date with a figure missing is refused: a blank PCB is not RM0", () => {
    const e = { ...valid(), pcbEnabled: true, taxYtdThrough: "2026-11", taxYtdWagesSen: 4500000, taxYtdEpfSen: 495000, taxYtdPcbSen: null };
    expect(employeeInputProblem(e)).toMatch(/Year to date: enter/);
    expect(employeeInputProblem({ ...e, taxYtdPcbSen: -1 })).toMatch(/RM 0.00 or more/);
    expect(employeeInputProblem({ ...e, taxYtdPcbSen: 0, taxYtdThrough: "2026-13" })).toMatch(/last month/);
  });

  test("a non-numeric amount is kept as NaN so the check refuses it", () => {
    const e = parseEmployeeInput({ empNo: "EMP-1", name: "A", basicSalarySen: "abc" }, TODAY);
    expect(employeeInputProblem(e)).toMatch(/Salary/);
  });

  test("keeps the work-permit and confirmation dates, trimmed; absent ones stay blank", () => {
    const e = parseEmployeeInput({ empNo: "EMP-1", name: "A", workPermitExpiry: " 2027-03-01 ", confirmDueOn: "2026-12-15" }, TODAY);
    expect(e.workPermitExpiry).toBe("2027-03-01");
    expect(e.confirmDueOn).toBe("2026-12-15");
    expect(parseEmployeeInput({ empNo: "EMP-1", name: "A" }, TODAY).workPermitExpiry).toBe("");
  });
});

describe("employeeInputProblem", () => {
  test("a complete record passes", () => {
    expect(employeeInputProblem(valid())).toBeNull();
  });

  test("Emp No and name are required", () => {
    expect(employeeInputProblem({ ...valid(), empNo: "" })).toMatch(/Employee No/);
    expect(employeeInputProblem({ ...valid(), empNo: "EMP 1" })).toMatch(/letters, digits/);
    expect(employeeInputProblem({ ...valid(), name: "" })).toMatch(/Name/);
  });

  test("resigned needs a date on or after joining, and only resigned has one", () => {
    expect(employeeInputProblem({ ...valid(), status: "RESIGNED" })).toMatch(/termination date/);
    expect(employeeInputProblem({ ...valid(), status: "RESIGNED", resignedOn: "2026-01-01", joinDate: "2026-02-01" })).toMatch(/before the join/);
    expect(employeeInputProblem({ ...valid(), status: "RESIGNED", resignedOn: "2026-11-30" })).toBeNull();
    expect(employeeInputProblem({ ...valid(), resignedOn: "2026-11-30" })).toMatch(/Only a resigned or terminated/);
  });

  test("the permit and confirmation dates, when given, must be real YMD dates", () => {
    expect(employeeInputProblem({ ...valid(), workPermitExpiry: "soon" })).toMatch(/Work permit expiry/);
    expect(employeeInputProblem({ ...valid(), confirmDueOn: "2026/12/15" })).toMatch(/Confirmation due/);
    expect(employeeInputProblem({ ...valid(), workPermitExpiry: "2027-03-01", confirmDueOn: "2026-12-15" })).toBeNull();
  });

  test("pay basis limits", () => {
    expect(employeeInputProblem({ ...valid(), basicSalarySen: -1 })).toMatch(/Salary/);
    expect(employeeInputProblem({ ...valid(), payMode: "DAILY", dailyRateSen: 0 })).toMatch(/rate per day/);
    expect(employeeInputProblem({ ...valid(), workingHoursPerDay: 7.5 })).toBeNull();
    expect(employeeInputProblem({ ...valid(), workingHoursPerDay: 7.25 })).toMatch(/one decimal/);
    expect(employeeInputProblem({ ...valid(), workingHoursPerDay: 0 })).toMatch(/Hours/);
    expect(employeeInputProblem({ ...valid(), workingDaysPerMonth: 32 })).toMatch(/Days/);
    expect(employeeInputProblem({ ...valid(), otMultiplier: 11 })).toMatch(/OT/);
  });
});
