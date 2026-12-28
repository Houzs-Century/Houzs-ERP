import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../hooks/useToast";
import { DialogProvider } from "../hooks/useDialog";
import { HrEmployees } from "./HrEmployees";

const { get, held } = vi.hoisted(() => ({ get: vi.fn(), held: { current: [] as string[] } }));

vi.mock("../api/client", async (orig) => ({
  ...(await orig<typeof import("../api/client")>()),
  api: { get, post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn(), putBinary: vi.fn(), fetchBlobUrl: vi.fn() },
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 7 }, can: (p: string) => held.current.includes(p), pageAccess: () => "none" }),
}));

const waiting = { id: 41, leaveStatus: "ANNUAL_LEAVE", half: null, option: "ANNUAL_LEAVE", startDate: "2027-01-03", endDate: "2027-01-05", reason: "", status: "PENDING", rejectReason: null, reviewedByName: null, reviewedAt: null, attachments: [], claimAmountSen: null, payrollPeriod: null, employeeName: "Ali Worker", empNo: "E1", workDate: "2027-01-03", reqInMin: 540, reqOutMin: 1080 };

function mount(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <ToastProvider>
          <DialogProvider>
            <HrEmployees />
          </DialogProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const asked = () => get.mock.calls.map(([u]) => String(u));

beforeEach(() => {
  get.mockReset();
  get.mockImplementation((u: string) =>
    u === "/api/attendance/leave"
      ? Promise.resolve({ types: [], settings: null, canApprove: true, mine: [], pending: [waiting], teamHistory: [] })
      : u === "/api/attendance/punch-fix"
        ? Promise.resolve({ canApprove: true, mine: [], pending: [waiting] })
        : new Promise(() => {}),
  );
});
afterEach(cleanup);

describe("somebody whose only HR right is to approve", () => {
  it.each([
    ["hr.leave.approve", "leave", "/api/attendance/leave", "Leave"],
    ["hr.punch.approve", "punch-fix", "/api/attendance/punch-fix", "Make-up Punches"],
  ])("%s sees that page alone, with the named request marked", async (perm, tab, url, shown) => {
    held.current = [perm];
    const { container } = mount(`/hr/employees?tab=${tab}&request=41`);
    await waitFor(() => expect(container.querySelector('[data-request-id="41"]')).toBeTruthy());
    const nav = [...screen.getByRole("navigation", { name: "HR navigation" }).querySelectorAll("button[title]")].map((b) => b.getAttribute("title"));
    expect(nav).toEqual([shown]);
    expect(asked().filter((u) => u !== url)).toEqual([]);
  });

  it("typing another tab's address does not open it", async () => {
    held.current = ["hr.punch.approve"];
    mount("/hr/employees?tab=payroll");
    await waitFor(() => expect(asked()).toEqual(["/api/attendance/punch-fix"]));
    expect(screen.queryByText("Fix a missed punch")).toBeNull();
  });
});
