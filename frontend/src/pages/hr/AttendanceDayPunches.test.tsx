import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttendanceDay, AttendanceResponse, PunchSide } from "./hrApi";

const side = (over: Partial<PunchSide>): PunchSide => ({ at: "", clock: "08:00", source: "PHONE", geo: "IN", siteName: "KL Warehouse", distanceM: 20, lat: 3, lng: 101, accuracyM: 10, hasPhoto: false, ...over });
const day = (id: number, over: Partial<AttendanceDay>): AttendanceDay => ({
  id, employeeId: id, workDate: "2026-12-16", status: "PRESENT", halfLeave: null, in: side({}), out: null, open: false, forgotOut: false, shiftEndMin: 1080, segments: [],
  lateMin: 0, regularMin: 0, otMin: 0, shortfallMin: 0, spanMin: null, notes: null, ...over,
});
const emp = (id: number, name: string) => ({ id, empNo: `HC00${id}`, name, position: "", department: null, linked: true, status: "ACTIVE" });

const ATT: AttendanceResponse = {
  date: "2026-12-16",
  today: "2026-12-17",
  shift: { startMin: 480, endMin: 1080, lateGraceMin: 10 },
  rows: [
    { employee: emp(1, "Forgot Out"), day: day(1, { forgotOut: true }) },
    { employee: emp(2, "Far Away"), day: day(2, { in: side({ geo: "OUT", distanceM: 5200 }), out: side({ clock: "18:05", geo: "NONE", siteName: null, distanceM: null }), otMin: 0 }) },
    { employee: emp(3, "Still Working"), day: day(3, { open: true }) },
    { employee: emp(4, "Not Here"), day: null },
    { employee: emp(5, "Back Again"), day: day(5, { out: side({ clock: "21:10" }), otMin: 180, shiftEndMin: 1050, segments: [{ in: side({ clock: "08:00" }), out: side({ clock: "12:02" }) }, { in: side({ clock: "13:31" }), out: side({ clock: "21:10" }) }] }) },
  ],
  sitesConfigured: 1,
  canManage: true,
};

vi.mock("./hrApi", () => ({
  HR: "/api/hr",
  useAttendance: () => ({ data: ATT, loading: false, fetching: false, placeholder: false, error: null, reload: vi.fn() }),
}));

import { AttendanceDayPunches } from "./AttendanceDayPunches";

afterEach(() => cleanup());

describe("Attendance day punches", () => {
  it("a forgotten punch shows No clock-out and no made-up time", () => {
    render(<AttendanceDayPunches date="2026-12-16" today="2026-12-17" onDate={vi.fn()} onFix={null} />);
    expect(screen.getByText("No clock-out")).toBeTruthy();
    expect(screen.getByText("1 with no clock-out")).toBeTruthy();
    expect(screen.queryByText("19:00")).toBeNull();
  });

  it("a punch outside the sites or without GPS reads outstation", () => {
    render(<AttendanceDayPunches date="2026-12-16" today="2026-12-17" onDate={vi.fn()} onFix={null} />);
    expect(screen.getByText("Outstation, 5.2 km from KL Warehouse")).toBeTruthy();
    expect(screen.getByText("Outstation, no GPS")).toBeTruthy();
  });

  it("a live shift reads On shift and a missing employee Not in", () => {
    render(<AttendanceDayPunches date="2026-12-16" today="2026-12-17" onDate={vi.fn()} onFix={null} />);
    expect(screen.getByText("On shift")).toBeTruthy();
    expect(screen.getByText("Not in")).toBeTruthy();
  });

  it("every clock pair of a day is listed, not just the first in and last out", () => {
    render(<AttendanceDayPunches date="2026-12-16" today="2026-12-17" onDate={vi.fn()} onFix={null} />);
    for (const t of ["12:02", "13:31", "21:10"]) expect(screen.getByText(t)).toBeTruthy();
  });

  it("overtime shows the time it starts counting from, per employee shift", () => {
    render(<AttendanceDayPunches date="2026-12-16" today="2026-12-17" onDate={vi.fn()} onFix={null} />);
    expect(screen.getByText("counts from 17:30")).toBeTruthy();
    expect(screen.getAllByText("counts from 18:00").length).toBe(3);
  });

  it("Edit hands the employee to the page when HR may manage", () => {
    const onFix = vi.fn();
    render(<AttendanceDayPunches date="2026-12-16" today="2026-12-17" onDate={vi.fn()} onFix={onFix} />);
    fireEvent.click(screen.getAllByText("Edit")[0]);
    expect(onFix).toHaveBeenCalledWith(1);
  });
});
