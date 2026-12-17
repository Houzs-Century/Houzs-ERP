import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyEmployeeInput } from "../../vendor/shared/hr-employee";
import type { Employee } from "./hrApi";

const q = <T,>(data: T) => ({ data, loading: false, fetching: false, placeholder: false, error: null, reload: vi.fn() });
const person = (id: number, name: string, over: Partial<Employee>): Employee => ({
  ...emptyEmployeeInput("2026-12-17"),
  id,
  empNo: `EMP-00${id}`,
  name,
  userName: null,
  userEmail: null,
  departmentName: null,
  updatedAt: "",
  ...over,
});
const EMPLOYEES = [person(1, "Staff One", {}), person(2, "Staff Two", { status: "RESIGNED", resignedOn: "2026-12-16" })];

vi.mock("./hrApi", () => ({
  useEmployees: () => q({ employees: EMPLOYEES }),
  useAttendance: () => q(null),
}));

import { EmployeeMasterPage } from "./EmployeeMasterPage";

afterEach(cleanup);

describe("EmployeeMasterPage former employees", () => {
  it("lists a leaver under Former employees so the termination date can be reopened", () => {
    const onPick = vi.fn();
    render(<EmployeeMasterPage onPickEmployee={onPick} onNew={vi.fn()} onBulk={vi.fn()} canManage />);
    expect(screen.getByText("Staff One")).toBeTruthy();
    expect(screen.queryByText("Staff Two")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Former employees (1)" }));
    expect(screen.queryByText("Staff One")).toBeNull();
    fireEvent.click(screen.getByText("Staff Two"));
    expect(onPick).toHaveBeenCalledWith(EMPLOYEES[1]);
  });
});
