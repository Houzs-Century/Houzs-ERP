import { act, cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkingHoursResponse, AttendanceResponse, AttendanceTransaction, WorkDay } from "./hrApi";

const EMP = [
  { id: 1, empNo: "HC0006", name: "Faslie Anak" },
  { id: 2, empNo: "HC0014", name: "Mohd Zaimir" },
  { id: 3, empNo: "HC0009", name: "Abd Khalid" },
];

const day = (employeeId: number, workDate: string, status: string, lateMin: number): WorkDay => ({
  attendanceId: employeeId * 100 + Number(workDate.slice(-2)),
  employeeId,
  workDate,
  status: status as WorkDay["status"],
  halfLeave: null,
  clockIn: status === "PRESENT" ? "08:00" : null,
  clockOut: status === "PRESENT" ? "18:00" : null,
  outSource: "PHONE",
  punchHours: status === "PRESENT" ? 8 : null,
  lateMin,
});

const WH: WorkingHoursResponse = {
  from: "2020-01-01",
  to: "2020-01-31",
  employees: EMP.map((e) => ({ id: e.id, empNo: e.empNo, name: e.name, departmentId: null, status: "ACTIVE", hoursPerDay: 8 })),
  departments: [],
  days: [
    day(1, "2020-01-06", "PRESENT", 0),
    day(1, "2020-01-07", "PRESENT", 20),
    day(2, "2020-01-08", "ABSENT", 0),
    day(3, "2020-01-09", "ANNUAL_LEAVE", 0),
    day(1, "2020-01-04", "REST_DAY", 0),
  ],
  entries: [],
  canManage: true,
};

const ATT: AttendanceResponse = {
  date: "2020-01-09",
  today: "2020-01-09",
  shift: { startMin: 480, endMin: 1080, lateGraceMin: 10 },
  rows: EMP.map((e) => ({ employee: { id: e.id, empNo: e.empNo, name: e.name, position: "", department: null, linked: true, status: "ACTIVE" }, day: null })),
  sitesConfigured: 1,
  canManage: true,
};

const tx = (employeeId: number, workDate: string, lateMin: number): AttendanceTransaction => ({
  employeeId,
  empNo: EMP[employeeId - 1].empNo,
  name: EMP[employeeId - 1].name,
  department: null,
  workDate,
  shiftStart: "09:00",
  shiftEnd: "17:30",
  restDay: false,
  holiday: null,
  earlyOutMin: 0,
  day: { id: 1, employeeId, workDate, status: "PRESENT", halfLeave: null, in: { at: "", clock: "09:20", source: "PHONE", geo: null, siteName: null, distanceM: null, lat: null, lng: null, accuracyM: null, hasPhoto: false }, out: null, open: false, forgotOut: false, shiftEndMin: 1050, segments: [], lateMin, regularMin: 0, otMin: 0, shortfallMin: 0, spanMin: null, notes: null },
});
const useTx = vi.hoisted(() => vi.fn());

vi.mock("./RefusedClockIns", () => ({ RefusedClockIns: () => null }));
vi.mock("./hrApi", () => ({
  HR: "/api/hr",
  useAttendanceTransactions: useTx,
  useWorkingHours: () => ({ data: WH, loading: false, fetching: false, placeholder: false, error: null, reload: vi.fn() }),
  useAttendance: () => ({ data: ATT, loading: false, fetching: false, placeholder: false, error: null, reload: vi.fn() }),
}));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: () => Promise.resolve(true) }) }));
vi.mock("./ClockRecordsHrRefused", () => ({ ClockRecordsHrRefused: () => null }));

import { AttendancePage } from "./AttendancePage";
import { api } from "../../api/client";

afterEach(() => cleanup());

beforeEach(() => {
  useTx.mockReturnValue({ data: { from: "2020-01-01", to: "2020-01-31", rows: [tx(1, "2020-01-07", 20), tx(2, "2020-01-07", 0)], canManage: true }, loading: false, fetching: false, placeholder: false, error: null, reload: vi.fn() });
});

const show = () => render(<MemoryRouter initialEntries={["/?month=2020-01"]}><AttendancePage /></MemoryRouter>);

describe("Attendance month grid redesign", () => {
  it("renders no grey '?' cell for days with no punch", () => {
    const { container } = show();
    expect(screen.queryByText("?")).toBeNull();
    expect(container.textContent).not.toContain("?");
  });

  it("marks only the real exceptions: late (L), absent (A), leave (V)", () => {
    show();
    expect(screen.getAllByText("L").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("A")).toBeTruthy();
    expect(screen.getByText("V")).toBeTruthy();
  });

  it("shows a present day as a dot, not a letter", () => {
    const { container } = show();
    expect(container.querySelectorAll('[class*="bg-synced/70"]').length).toBeGreaterThanOrEqual(1);
  });

  it("drops the misleading 'No punch' legend", () => {
    show();
    expect(screen.queryByText("No punch")).toBeNull();
  });

  it("totals count present plus late into PRES, and split absent and leave", () => {
    show();
    const rowOf = (name: string) => screen.getByText(name).closest("tr")!;
    const totalsOf = (name: string) => [...rowOf(name).querySelectorAll("td")].slice(0, 5).map((td) => String(td.textContent).trim());
    expect(totalsOf("Faslie Anak")).toEqual(["2", "1", "20m", "0", "0"]);
    expect(totalsOf("Mohd Zaimir")).toEqual(["0", "0", "-", "1", "0"]);
    expect(totalsOf("Abd Khalid")).toEqual(["0", "0", "-", "0", "1"]);
  });

  it("removes a recorded day through the delete endpoint", async () => {
    const del = vi.spyOn(api, "del").mockResolvedValue(undefined);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Faslie Anak 2020-01-06" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove day" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith("/api/hr/attendance/106"));
    del.mockRestore();
  });

  it("offers no Remove day on a day with no record", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Faslie Anak 2020-01-10" }));
    expect(screen.getByRole("heading", { name: "Record attendance" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove day" })).toBeNull();
  });

  it("opens one person's late days, with the minutes, from the late count", () => {
    show();
    const row = screen.getByText("Faslie Anak").closest("tr")!;
    fireEvent.click(within(row).getByTitle("See the late days"));
    expect(useTx).toHaveBeenLastCalledWith("2020-01-01", "2020-01-31");
    expect(screen.getByRole("button", { name: /^Late\s*1$/ }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByLabelText("Employee") as HTMLSelectElement).value).toBe("1");
    expect(screen.getAllByText("20m").length).toBeGreaterThanOrEqual(1);
  });
});

describe("Attendance left open over New Year", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-31T15:59:00Z")); });
  afterEach(() => { vi.useRealTimers(); });
  const newYear = () => {
    vi.setSystemTime(new Date("2026-12-31T16:01:00Z"));
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  };
  const open = (at: string) => render(<MemoryRouter initialEntries={[at]}><AttendancePage /></MemoryRouter>);
  const next = () => screen.getByRole<HTMLButtonElement>("button", { name: "›" });

  it("moves on to January by itself when it stood on this month", () => {
    open("/");
    expect(screen.getByText("2026-12")).toBeTruthy();
    expect(next().disabled).toBe(true);
    newYear();
    expect(screen.getByText("2027-01")).toBeTruthy();
  });

  it("lets December, held in the address, go on to January", () => {
    open("/?month=2026-12");
    expect(next().disabled).toBe(true);
    newYear();
    expect(next().disabled).toBe(false);
    fireEvent.click(next());
    expect(screen.getByText("2027-01")).toBeTruthy();
  });

  it("stays on a month somebody picked", () => {
    open("/?month=2026-10");
    newYear();
    expect(screen.getByText("2026-10")).toBeTruthy();
  });
});
