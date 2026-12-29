/* A short-hour dock HR cancels stays on the list as cancelled and can be put back (owner 2026-12-29). */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiPost, apiDel, confirm, reload, state } = vi.hoisted(() => ({ apiPost: vi.fn(), apiDel: vi.fn(), confirm: vi.fn(), reload: vi.fn(), state: { canManage: true } }));
const dock = (id: number, name: string, hours: number, cancelledAt: string | null) => ({ id, employeeId: id, empNo: `ZZ${id}`, name, workDate: "2026-12-03", hours, source: "AUTO", note: "Auto", cancelledAt });
const DOCKS = [dock(1, "ZZTEST Docked", 1.25, null), dock(2, "ZZTEST Cancelled", 4.5, "2026-12-28T06:52:18Z")];

vi.mock("../../api/client", () => ({ api: { get: vi.fn(), post: apiPost, del: apiDel } }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm }) }));
vi.mock("./hrApi", () => ({
  HR: "/api/hr",
  useLaborCost: () => ({ data: null, loading: false, error: null, reload }),
  useHourDeductions: () => ({ data: { period: "2026-12", deductions: DOCKS, totalHours: 1.25, canManage: state.canManage }, loading: false, error: null, reload }),
}));

import { LaborCostTab } from "./LaborCostTab";

const show = () => render(<MemoryRouter initialEntries={["/?period=2026-12"]}><LaborCostTab /></MemoryRouter>);
const rowOf = (name: string) => within(screen.getByText(name).closest("tr") as HTMLElement);

beforeEach(() => {
  state.canManage = true;
  confirm.mockReset().mockResolvedValue(true);
  apiPost.mockReset().mockResolvedValue({ ok: true });
  apiDel.mockReset().mockResolvedValue({ ok: true });
  reload.mockReset();
});
afterEach(() => cleanup());

describe("short-hour docks", () => {
  it("shows a cancelled dock as cancelled and leaves its hours out of the total", () => {
    show();
    expect(rowOf("ZZTEST Docked").getByText("Docked")).toBeTruthy();
    expect(rowOf("ZZTEST Cancelled").getByText("Cancelled")).toBeTruthy();
    expect(screen.getByText(/1\.25 hours docked, 1 cancelled by HR\./)).toBeTruthy();
    expect(screen.queryByText("-5.75h")).toBeNull();
  });
  it("Undo cancels a docked one, Put back docks a cancelled one", async () => {
    show();
    fireEvent.click(rowOf("ZZTEST Docked").getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(apiDel).toHaveBeenCalledWith("/api/hr/hour-deductions/1"));
    fireEvent.click(rowOf("ZZTEST Cancelled").getByRole("button", { name: "Put back" }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/hr/hour-deductions/2/restore", {}));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  });
  it("changes nothing when HR says no, and offers nothing to who may only read", async () => {
    confirm.mockResolvedValue(false);
    show();
    fireEvent.click(rowOf("ZZTEST Cancelled").getByRole("button", { name: "Put back" }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(apiPost).not.toHaveBeenCalled();
    cleanup();
    state.canManage = false;
    show();
    expect(screen.queryByRole("button", { name: /Undo|Put back/ })).toBeNull();
  });
});
