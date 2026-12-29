/* HR changes or adds overtime on OT Requests (owner 2026-12-25). */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiPost, apiPut, reload } = vi.hoisted(() => ({ apiPost: vi.fn(), apiPut: vi.fn(), reload: vi.fn() }));
const row = (id: number, status: string, employeeName: string) => ({ id, workDate: "2026-12-04", startMin: 1080, endMin: 1349, note: "", status, rejectReason: null, employeeName, empNo: `ZZ${id}`, reviewedAt: null });
const CLAIMS = { month: "2026-12", cycle: { from: "2026-11-23", to: "2026-12-22" }, claims: [row(1, "PENDING", "ZZTEST One"), row(2, "CONFIRMED", "ZZTEST Two")] };
const PEOPLE = { canManage: true, employees: [{ id: 5, name: "ZZTEST Helper", empNo: "ZZ5", position: "Helper" }, { id: 6, name: "ZZTEST Driver", empNo: "ZZ6", position: "Lorry Driver" }] };

vi.mock("../../api/client", () => ({ api: { get: vi.fn(), post: apiPost, put: apiPut } }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn(async () => true) }) }));
vi.mock("../../hooks/useQuery", () => ({ useQuery: (key: unknown) => ({ data: Array.isArray(key) ? CLAIMS : PEOPLE, loading: false, error: null, reload }) }));

import { OtRequestsPage } from "./OtRequestsPage";
import { windowMinutes } from "./OtEditModal";

const show = (canEdit: boolean) => render(<MemoryRouter initialEntries={["/?period=2026-12"]}><OtRequestsPage canEdit={canEdit} /></MemoryRouter>);
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  apiPost.mockReset().mockResolvedValue({ ok: true });
  apiPut.mockReset().mockResolvedValue({ ok: true });
  reload.mockReset();
});
afterEach(() => cleanup());

describe("changing overtime on OT Requests", () => {
  it("a supervisor who only confirms sees neither button", () => {
    show(false);
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add overtime" })).toBeNull();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeTruthy();
  });

  it("saves the new times with a reason", async () => {
    show(true);
    click("Change");
    type(/^Start/, "19:00");
    type(/^End/, "22:00");
    expect((screen.getByRole("button", { name: "Save and confirm" }) as HTMLButtonElement).disabled).toBe(true);
    type(/^Reason/, "Per OT form");
    expect(screen.getByText(/3h 00m will be paid/)).toBeTruthy();
    click("Save and confirm");
    await waitFor(() => expect(apiPut).toHaveBeenCalledWith("/api/hr/overtime/1", { startHHMM: "19:00", endHHMM: "22:00", reason: "Per OT form" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it("adds an overnight one, and does not offer drivers", async () => {
    show(true);
    click("Add overtime");
    expect(screen.queryByText(/ZZTEST Driver/)).toBeNull();
    type(/^Employee/, "5");
    type(/^OT date$/, "26/11/2026");
    fireEvent.blur(screen.getByLabelText(/^OT date$/));
    type(/^Start/, "19:30");
    type(/^End/, "04:00");
    type(/^Reason/, "SPCC setup");
    expect(screen.getByText(/8h 30m will be paid, ending the next day/)).toBeTruthy();
    click("Save and confirm");
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/hr/overtime", { employeeId: 5, workDate: "2026-11-26", startHHMM: "19:30", endHHMM: "04:00", reason: "SPCC setup" }));
  });

  it("takes back a confirmed one, and keeps the window open with the server's answer when refused", async () => {
    apiPost.mockRejectedValue(new Error("2026-12 payroll is finalised."));
    show(true);
    click(/^Confirmed/);
    click("Change");
    type(/^Reason/, "Outstation day");
    click("Reject instead");
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/hr/overtime/2/unconfirm", { reason: "Outstation day" }));
    expect((await screen.findByRole("alert")).textContent).toContain("finalised");
  });

  it("equal start and end is no window", () => {
    expect(windowMinutes("19:00", "19:00")).toBeNull();
    expect(windowMinutes("23:00", "00:00")).toBe(60);
  });
});
