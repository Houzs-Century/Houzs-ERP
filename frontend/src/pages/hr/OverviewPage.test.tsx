import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { todayMY } from "../../vendor/shared/format";
import type { AttendanceResponse, PayrollResponse, WorkDay, WorkingHoursResponse } from "./hrApi";

const PERIOD = todayMY().slice(0, 7);
const TODAY = todayMY().slice(0, 10);
const q = <T,>(data: T) => ({ data, loading: false, fetching: false, placeholder: false, error: null, reload: vi.fn() });
const { net } = vi.hoisted(() => ({ net: { state: "ok" as "ok" | "down" | "retrying" | "empty", reload: vi.fn() } }));
const served = <T,>(data: T, empty: unknown = data) =>
  net.state === "ok" ? q(data)
    : net.state === "empty" ? q(empty as T)
      : { ...q(null as T), loading: net.state === "retrying", error: net.state === "down" ? "Something went wrong on our end." : null, reload: net.reload };

const plusDays = (ymd: string, n: number): string => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const EMP = [
  { id: 1, name: "Faslie Anak", status: "ACTIVE", isOutsource: false, userId: 11, position: "Lorry Driver", workPermitExpiry: "", confirmDueOn: "" },
  { id: 2, name: "Mohd Zaimir", status: "ACTIVE", isOutsource: false, userId: null, position: "Warehouse Crew", workPermitExpiry: "", confirmDueOn: "" },
  { id: 3, name: "Abd Khalid", status: "ACTIVE", isOutsource: true, userId: 13, position: "Warehouse Crew", workPermitExpiry: plusDays(TODAY, 30), confirmDueOn: plusDays(TODAY, 45) },
];

const wday = (employeeId: number, status: string, lateMin: number): WorkDay => ({
  attendanceId: employeeId,
  employeeId,
  workDate: `${PERIOD}-01`,
  status: status as WorkDay["status"],
  halfLeave: null,
  clockIn: null,
  clockOut: null,
  outSource: "PHONE",
  punchHours: null,
  lateMin,
});

const WH = {
  from: `${PERIOD}-01`,
  to: `${PERIOD}-01`,
  employees: EMP.map((e) => ({ id: e.id, empNo: `HC${e.id}`, name: e.name, departmentId: null, status: "ACTIVE", hoursPerDay: 8 })),
  departments: [],
  days: [wday(1, "PRESENT", 0), wday(2, "PRESENT", 30), wday(3, "ABSENT", 0)],
  entries: [],
  canManage: true,
} as unknown as WorkingHoursResponse;

const ATT = {
  date: TODAY,
  today: TODAY,
  shift: { startMin: 0, endMin: 1080, lateGraceMin: 0 },
  rows: EMP.map((e) => ({ employee: { id: e.id, empNo: `HC${e.id}`, name: e.name, position: e.position, department: null, linked: !!e.userId, status: "ACTIVE" }, day: null })),
  sitesConfigured: 1,
  canManage: true,
} as unknown as AttendanceResponse;

const PAY = {
  period: PERIOD,
  stored: true,
  projected: false,
  locked: false,
  status: "DRAFT",
  monthFinished: false,
  slips: [{ grossSen: 100000, netSen: 90000 }],
  canManage: true,
  canApprove: true,
} as unknown as PayrollResponse;

vi.mock("./hrApi", () => ({
  HR: "/api/hr",
  useEmployees: () => served({ employees: EMP, canManage: true }, { employees: [], canManage: true }),
  useAttendance: () => served(ATT, { ...ATT, rows: [] }),
  usePayroll: () => served(PAY, { ...PAY, status: "PAID", slips: [] }),
  useHolidays: () => served({ holidays: [{ date: "2099-12-25", name: "Christmas Day" }] }, { holidays: [] }),
  useWorkingHours: () => served(WH, { ...WH, employees: [], days: [] }),
}));
vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock("../../hooks/useQuery", () => ({
  useQuery: (key: unknown) => {
    const k = String(Array.isArray(key) ? key[0] : key);
    if (k.includes("ot")) return served({ claims: [{ status: "PENDING" }, { status: "CONFIRMED" }] }, { claims: [] });
    if (k.includes("penalt")) return served({ penalties: [{ status: "PENDING_APPROVAL" }, { status: "APPROVED" }] }, { penalties: [] });
    return q(undefined);
  },
}));

import { OverviewPage } from "./OverviewPage";

afterEach(() => { cleanup(); net.state = "ok"; net.reload.mockReset(); });
const show = () => render(<OverviewPage onNavigate={vi.fn()} onPickEmployee={vi.fn()} />);

describe("HR Overview dashboard", () => {
  it("renders the month attendance chart with its on-time summary", () => {
    show();
    expect(screen.getByText(/^Attendance ·/)).toBeTruthy();
    expect(screen.getByText("on-time")).toBeTruthy();
  });

  it("ranks the month's late employees", () => {
    show();
    expect(screen.getByText("Most late this month")).toBeTruthy();
    expect(screen.getAllByText("Mohd Zaimir").length).toBeGreaterThanOrEqual(1);
  });

  it("surfaces the data-backed attention items", () => {
    show();
    expect(screen.getByText(/without an ERP account/)).toBeTruthy();
    expect(screen.getByText(/overtime to confirm/)).toBeTruthy();
    expect(screen.getByText(/to approve/)).toBeTruthy();
    expect(screen.getByText(/Payroll is still in draft/)).toBeTruthy();
  });

  it("lists an upcoming public holiday instead of the empty state", () => {
    show();
    expect(screen.getByText("Christmas Day")).toBeTruthy();
    expect(screen.queryByText("No public holidays ahead.")).toBeNull();
  });

  it("reveals a per-day name breakdown when a chart bar is hovered", () => {
    show();
    expect(screen.queryByText("On time")).toBeNull();
    expect(screen.queryByText("Faslie Anak")).toBeNull();
    fireEvent.mouseEnter(screen.getByTestId("chart-day-1"));
    expect(screen.getByText("On time")).toBeTruthy();
    expect(screen.getByText("Faslie Anak")).toBeTruthy();
    fireEvent.mouseLeave(screen.getByTestId("chart-day-1"));
    expect(screen.queryByText("On time")).toBeNull();
  });

  it("flags a work permit expiring and lists the permit and confirmation dates in Coming up", () => {
    show();
    expect(screen.getByText(/work permits? expiring/i)).toBeTruthy();
    expect(screen.getByText(/Abd Khalid.*work permit/)).toBeTruthy();
    expect(screen.getByText(/Abd Khalid.*confirmation/)).toBeTruthy();
  });
});

describe("HR Overview when the office data does not load", () => {
  const NOTHING = ["No employees yet.", "Nothing needs attention right now.", "Nothing coming up."];

  it("says what could not be loaded, with a retry, and never that there is nothing", () => {
    net.state = "down";
    show();
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
      "Couldn't load the headcount.Try again",
      "Couldn't load what is coming up.Try again",
      "Couldn't load this list. There may be work waiting for you.Try again",
    ]);
    for (const t of NOTHING) expect(screen.queryByText(t)).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[0]!);
    expect(net.reload).toHaveBeenCalledTimes(1);
  });

  it("says Loading while a retry is on its way", () => {
    net.state = "retrying";
    show();
    expect(screen.queryByRole("alert")).toBeNull();
    for (const t of NOTHING) expect(screen.queryByText(t)).toBeNull();
  });

  it("still says there is nothing when the answer came back empty", () => {
    net.state = "empty";
    show();
    expect(screen.queryByRole("alert")).toBeNull();
    for (const t of NOTHING) expect(screen.getByText(t)).toBeTruthy();
  });
});
