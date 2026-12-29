import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyEmployeeInput } from "../../vendor/shared/hr-employee";
import type { Employee } from "./hrApi";

const h = vi.hoisted(() => ({ patch: vi.fn() }));
vi.mock("../../api/client", () => ({ api: { patch: h.patch, get: vi.fn(), post: vi.fn(), del: vi.fn() } }));
vi.mock("./hrApi", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useEmployeeOptions: () => ({ data: { accounts: [], departments: [], nextEmpNo: { staff: "EMP-001", outsource: "OSC-001" } }, loading: false, error: null }),
  useSalaryHistory: () => ({ data: { history: [] }, loading: false, error: null, reload: vi.fn() }),
}));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
import { EmployeeDrawer } from "./EmployeeDrawer";

const employee: Employee = {
  ...emptyEmployeeInput("2025-01-01"), id: 1, empNo: "TEST-1", name: "Test Person", pcbEnabled: true, taxResidency: "RESIDENT", taxCategory: "SINGLE", taxChildReliefSen: 0,
  userName: null, userEmail: null, departmentName: null, updatedAt: "",
};
const open = () => render(<EmployeeDrawer employee={employee} canManage onClose={vi.fn()} onSaved={vi.fn()} />);

beforeEach(() => { h.patch.mockReset().mockResolvedValue({}); });
afterEach(cleanup);

it("the year to date is asked for once its month is picked, and saved in sen", async () => {
  open();
  expect(screen.queryByLabelText(/Gross pay so far/)).toBeNull();
  fireEvent.change(screen.getByLabelText(/Paid outside the ERP up to/), { target: { value: "2026-11" } });
  fireEvent.change(screen.getByLabelText(/Gross pay so far/), { target: { value: "45,000.50" } });
  fireEvent.change(screen.getByLabelText(/Employee EPF so far/), { target: { value: "4950" } });
  expect(screen.getByText(/enter the gross pay, EPF and PCB/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/PCB so far/), { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: /Save/ }));
  await waitFor(() => expect(h.patch).toHaveBeenCalled());
  expect(h.patch.mock.calls[0][1]).toMatchObject({ taxYtdThrough: "2026-11", taxYtdWagesSen: 4500050, taxYtdEpfSen: 495000, taxYtdPcbSen: 0, taxYtdReliefSen: null });
});

it("clearing the month clears the figures with it", async () => {
  open();
  fireEvent.change(screen.getByLabelText(/Paid outside the ERP up to/), { target: { value: "2026-11" } });
  fireEvent.change(screen.getByLabelText(/Gross pay so far/), { target: { value: "45000" } });
  fireEvent.change(screen.getByLabelText(/Paid outside the ERP up to/), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: /Save/ }));
  await waitFor(() => expect(h.patch).toHaveBeenCalled());
  expect(h.patch.mock.calls[0][1]).toMatchObject({ taxYtdThrough: null, taxYtdWagesSen: null });
});
