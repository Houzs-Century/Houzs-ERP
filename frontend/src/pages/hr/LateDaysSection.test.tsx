import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LateDaysResponse } from "./hrApi";

const { apiPut, reload, seed } = vi.hoisted(() => ({ apiPut: vi.fn(), reload: vi.fn(), seed: { data: null as unknown } }));

vi.mock("../../api/client", () => ({ api: { get: vi.fn(), put: apiPut } }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useQuery", () => ({ useQuery: () => ({ data: seed.data, loading: false, fetching: false, placeholder: false, error: null, reload }) }));

import { LateDaysSection } from "./LateDaysSection";

const DATA: LateDaysResponse = {
  from: "2026-12-23",
  to: "2027-01-22",
  days: [{ workDate: "2026-12-24", shiftStart: "09:00", clockIn: "09:48", punchLateMin: 48, lateMin: 48, adjustment: null }],
  lateDays: 1,
  forfeitOver: 3,
  lateFromMin: 10,
  locked: false,
  canManage: true,
};
const onAdjusted = vi.fn();
const show = (over: Partial<LateDaysResponse> = {}) => {
  seed.data = { ...DATA, ...over };
  return render(<LateDaysSection period="2027-01" employeeId={7} onAdjusted={onAdjusted} />);
};

beforeEach(() => {
  apiPut.mockReset().mockResolvedValue({ ok: true });
  onAdjusted.mockReset();
});
afterEach(() => cleanup());

describe("LateDaysSection", () => {
  it("cancels a late day only with a reason, then refreshes the payslip", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: /^Adjust/ }));
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Client visit" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onAdjusted).toHaveBeenCalled());
    expect(apiPut).toHaveBeenCalledWith("/api/hr/late-days", { employeeId: 7, workDate: "2026-12-24", lateMin: 0, reason: "Client visit" });
  });

  it("offers no change once the month is finalised", () => {
    show({ locked: true });
    expect(screen.queryByRole("button", { name: /^Adjust/ })).toBeNull();
    expect(screen.getByText(/This month is finalised/)).toBeTruthy();
  });
});
