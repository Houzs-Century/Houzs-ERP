import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Payslip } from "./hrApi";

const slip = (employeeId: number, statutoryAge: Payslip["detail"]["statutoryAge"]): Payslip => ({
  id: employeeId, employeeId, period: "2026-12", status: "DRAFT", empNo: `ZZ${employeeId}`, employeeName: `ZZTEST ${employeeId}`, departmentName: null, payMode: "MONTHLY",
  fullSalarySen: 200000, dayRateSen: 8000, hourRateSen: 800, daysWorked: 26, absentDays: 0, absenceDeductionSen: 0, shortHours: 0, shortHourDeductionSen: 0, basicEarnedSen: 200000,
  otWeekdayHours: 0, otSundayHours: 0, otHolidayHours: 0, otWeekdayPaySen: 0, otSundayPaySen: 0, otHolidayPaySen: 0, otPaySen: 0,
  allowancesSen: 0, commissionSen: 0, tripAllowanceSen: 0, backpaySen: 0, grossSen: 200000, epfEmployeeSen: 0, epfEmployerSen: 8000, socsoEmployeeSen: 0, socsoEmployerSen: 2440, skbbkEmployeeSen: 1465, eisEmployeeSen: 0, eisEmployerSen: 0,
  pcbSen: 0, pcbStatus: "DISABLED", statutoryEmployeeSen: 1465, advanceSen: 0, penaltySen: 0, netSen: 198535, paymentMethod: "CASH", bankName: null, bankAccount: null,
  detail: { absentDates: [], otDays: [], advanceDates: [], pcbNote: "", statutoryAge }, approvedAt: null, paidAt: null,
});

const h = vi.hoisted(() => ({ slips: [] as unknown[] }));
vi.mock("./hrApi", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  usePayroll: () => ({ data: { period: "2026-12", cycle: { from: "2026-11-23", to: "2026-12-22" }, stored: true, projected: false, locked: false, status: "DRAFT", monthFinished: true, slips: h.slips, canManage: false, canApprove: false }, loading: false, error: null, reload: vi.fn() }),
}));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock("./LateDaysSection", () => ({ LateDaysSection: () => null }));
import { PayrollTab } from "./PayrollTab";

const open = (slips: Payslip[]) => {
  h.slips = slips;
  render(<MemoryRouter initialEntries={["/?period=2026-12"]}><PayrollTab /></MemoryRouter>);
  fireEvent.click(screen.getByText(`ZZTEST ${slips[0].employeeId}`));
};

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(cleanup);

describe("the age rule on a payslip", () => {
  it("an unknown age is said on the slip and counted as needing review", () => {
    open([slip(1, "UNKNOWN"), slip(2, "UNDER_60")]);
    expect(screen.getByText(/Age not known: no valid IC number/)).toBeTruthy();
    expect(screen.getByText("1 items need review")).toBeTruthy();
  });

  it("the rates from 60 are said on the slip and need no review", () => {
    open([slip(1, "FROM_60")]);
    expect(screen.getByText(/Aged 60 or over/)).toBeTruthy();
    expect(screen.getByText("all good")).toBeTruthy();
  });

  it("nothing is said under 60, or on a slip made before the rule", () => {
    open([slip(1, "UNDER_60")]);
    expect(screen.queryByText(/Aged 60|Age not known/)).toBeNull();
    cleanup();
    open([slip(1, undefined)]);
    expect(screen.queryByText(/Aged 60|Age not known/)).toBeNull();
  });
});
