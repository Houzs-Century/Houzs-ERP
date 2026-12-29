import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Payslip } from "./hrApi";

const slip = (employeeId: number, over: Partial<Payslip>): Payslip => ({
  id: employeeId, employeeId, period: "2026-12", status: "DRAFT", empNo: `ZZ${employeeId}`, employeeName: `ZZTEST ${employeeId}`, departmentName: null, payMode: "MONTHLY",
  fullSalarySen: 200000, dayRateSen: 8000, hourRateSen: 800, daysWorked: 26, absentDays: 0, absenceDeductionSen: 0, shortHours: 0, shortHourDeductionSen: 0, basicEarnedSen: 200000,
  otWeekdayHours: 0, otSundayHours: 0, otHolidayHours: 0, otWeekdayPaySen: 0, otSundayPaySen: 0, otHolidayPaySen: 0, otPaySen: 0,
  allowancesSen: 0, commissionSen: 0, tripAllowanceSen: 0, backpaySen: 0, grossSen: 200000, epfEmployeeSen: 0, epfEmployerSen: 0, socsoEmployeeSen: 0, socsoEmployerSen: 0, skbbkEmployeeSen: 0, eisEmployeeSen: 0, eisEmployerSen: 0,
  pcbSen: 0, pcbStatus: "DISABLED", statutoryEmployeeSen: 0, advanceSen: 0, penaltySen: 0, netSen: 200000, paymentMethod: "CASH", bankName: null, bankAccount: null,
  detail: { absentDates: [], otDays: [], advanceDates: [], pcbNote: "" }, approvedAt: null, paidAt: null, ...over,
});

const docked = [
  slip(1, { absentDays: 5, absenceDeductionSen: 40000, basicEarnedSen: 160000, otPaySen: 23000, allowancesSen: 6000, grossSen: 189000, netSen: 189000 }),
  slip(2, { absentDays: 1, absenceDeductionSen: 8000, shortHours: 4.5, shortHourDeductionSen: 3600, basicEarnedSen: 188400, grossSen: 188400, advanceSen: 30000, netSen: 158400 }),
  slip(3, {}),
];
const h = vi.hoisted(() => ({ slips: [] as unknown[] }));
vi.mock("./hrApi", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  usePayroll: () => ({ data: { period: "2026-12", cycle: { from: "2026-11-23", to: "2026-12-22" }, stored: true, projected: false, locked: false, status: "DRAFT", monthFinished: true, slips: h.slips, canManage: false, canApprove: false }, loading: false, error: null, reload: vi.fn() }),
}));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
import { absenceLateReasons } from "./absenceLate";
import { PayrollTab } from "./PayrollTab";

const show = () => render(<MemoryRouter initialEntries={["/?period=2026-12"]}><PayrollTab /></MemoryRouter>);
const cell = (employeeId: number, key: string) => document.querySelector(`tr[data-rowkey='${employeeId}'] td[data-col-key='${key}']`)?.textContent ?? null;
const sen = (text: string | null) => {
  const money = /(-?)RM ([\d,]+\.\d\d)/.exec(text ?? "");
  return money ? Math.round(Number(money[2].replaceAll(",", "")) * 100) * (money[1] ? -1 : 1) : 0;
};

beforeEach(() => { h.slips = docked; localStorage.clear(); sessionStorage.clear(); });
afterEach(cleanup);

describe("absence and late pay on the payroll table", () => {
  it("shows what was taken off and why, apart from the other deductions", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Show amounts" }));
    expect(cell(1, "absence")).toBe("-RM 400.005 days absent");
    expect(cell(1, "ded")).toBe("—");
    expect(cell(2, "absence")).toBe("-RM 116.001 day absent4.5 h short");
    expect(cell(2, "ded")).toBe("-RM 300.00");
    expect(cell(3, "absence")).toBe("—");
  });

  it("a row adds up from the basic salary to the net pay", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Show amounts" }));
    for (const id of [1, 2, 3]) {
      expect(sen(cell(id, "net"))).toBeGreaterThan(0);
      expect(["basic", "allow", "trip", "ot", "absence", "ded"].reduce((a, k) => a + sen(cell(id, k)), 0)).toBe(sen(cell(id, "net")));
    }
  });

  it("the gross card says how much came off before it, and hides it with the other amounts", () => {
    show();
    expect(screen.getByText("3 employees · after RM •••••• absence / late")).toBeTruthy();
    expect(document.body.textContent).not.toContain("516.00");
    fireEvent.click(screen.getByRole("button", { name: "Show amounts" }));
    expect(screen.getByText("3 employees · after RM 516.00 absence / late")).toBeTruthy();
    cleanup();
    h.slips = [slip(3, {})];
    show();
    expect(screen.getByText("1 employees")).toBeTruthy();
  });

  it("a hidden amount already has the room of a shown one, since the first paint fixes the column widths", () => {
    show();
    for (const key of ["basic", "absence", "net"]) expect(document.querySelector(`tr[data-rowkey='1'] td[data-col-key='${key}'] .min-w-\\[84px\\]`)?.textContent).toBe("RM ••••••");
  });

  it("a half-day absence counts as half a day", () => {
    expect(absenceLateReasons({ absenceDeductionSen: 4000, shortHourDeductionSen: 0, dayRateSen: 8000, shortHours: 0 })).toEqual(["0.5 day absent"]);
    expect(absenceLateReasons({ absenceDeductionSen: 12000, shortHourDeductionSen: 0, dayRateSen: 8000, shortHours: 0 })).toEqual(["1.5 days absent"]);
  });
});
