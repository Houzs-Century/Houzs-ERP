import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNotifications } from "../hooks/useNotifications";
import { ToastProvider } from "../hooks/useToast";
import { DialogProvider } from "../hooks/useDialog";
import { AuthGate } from "./AuthGate";

const { get, post, isPhone } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), isPhone: { current: true } }));

vi.mock("../api/client", async (orig) => ({
  ...(await orig<typeof import("../api/client")>()),
  api: { get, post, put: vi.fn(), patch: vi.fn(), del: vi.fn(), putBinary: vi.fn(), fetchBlobUrl: vi.fn() },
}));
vi.mock("../mobile/useIsMobile", () => ({ useIsMobile: () => isPhone.current, useShellIsMobile: () => isPhone.current, isMobileViewportNow: () => isPhone.current }));
vi.mock("./AuthContext", () => ({
  useAuth: () => ({
    user: { id: 7, name: "Worker", permissions: [], permissions_set: new Set(), capabilities: [] },
    loading: false,
    hasUsers: true,
    can: () => false,
    pageAccess: () => "none",
    logout: vi.fn(),
    reload: vi.fn(),
  }),
}));

const row = {
  id: 1, project_id: 77, project_code: "PRJ-77", project_name: "Penang Fair", brand: null, action: "note",
  from_value: null, to_value: null, note: "Booth moved", user_id: 2, user_name: "Aina", user_email: null,
  user_profile_pic_r2_key: null, created_at: "2026-12-01T02:00:00Z",
};
const reads = () => get.mock.calls.filter(([u]) => String(u).startsWith("/api/notifications")).length;

function mount(path: string, children = <div />) {
  window.history.replaceState(null, "", path);
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <ToastProvider>
          <DialogProvider>
            <AuthGate>{children}</AuthGate>
          </DialogProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  isPhone.current = true;
  get.mockReset();
  post.mockReset();
  post.mockResolvedValue({});
  get.mockImplementation((u: string) =>
    u.startsWith("/api/notifications")
      ? Promise.resolve({ feed: [row], unread_by_project: { 77: 6 }, total_unread: 6 })
      : new Promise(() => {}),
  );
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
  vi.useRealTimers();
});

describe("the phone app gets the same notices as the computer", () => {
  it("lists the unread project notices under Updates and marks them read", async () => {
    mount("/activity-inbox");
    expect(await screen.findByText("Penang Fair", {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByText("No updates yet")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /mark updates read/i }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/projects/77/read", {}));
  });

  it("opens the project of the tapped row", async () => {
    mount("/activity-inbox");
    await userEvent.click(await screen.findByText("Penang Fair", {}, { timeout: 8000 }));
    await waitFor(() => expect(post.mock.calls.some(([u]) => u === "/api/projects/77/read")).toBe(true), { timeout: 8000 });
  });

  it("counts what waits on the reader on the Profile tab and its Notifications row, not project news", async () => {
    const notice = { id: "ann-2", title: "SO amendment ZZTEST-A1 needs approval", body: "", source: "so_amendment", createdAt: "2026-12-01T02:00:00Z", category: "GENERAL" };
    get.mockImplementation((u: string) => {
      if (u.startsWith("/api/notifications")) return Promise.resolve({ feed: [row], unread_by_project: { 77: 6 }, total_unread: 6 });
      return u.includes("scope=system") ? Promise.resolve({ data: [notice], ackedIds: [] }) : new Promise(() => {});
    });
    mount("/profile");
    expect(await screen.findByRole("button", { name: "Profile, 1 unread" }, { timeout: 8000 })).toBeTruthy();
    expect((await screen.findByText("Notifications", {}, { timeout: 8000 })).closest("div, button")?.parentElement?.textContent).toContain("1");
  });

  it("does not keep asking while the phone is in the background", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount("/activity-inbox");
    await waitFor(() => expect(reads()).toBe(1), { timeout: 8000 });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
    expect(reads()).toBe(1);
  });

  it("opens the phone's own leave screen from a leave notice", async () => {
    const notice = { id: "ann-1", title: "Leave to approve: Ali", body: "", source: "hr_request:1:leave:do:41:2027-01", createdAt: "2026-12-01T02:00:00Z", category: "GENERAL" };
    get.mockImplementation((u: string) =>
      u.includes("scope=system") ? Promise.resolve({ data: [notice], ackedIds: [] }) : new Promise(() => {}),
    );
    mount("/announcements");
    await userEvent.click(await screen.findByRole("button", { name: /^Notifications/ }, { timeout: 8000 }));
    await userEvent.click(await screen.findByText("Ali", {}, { timeout: 8000 }));
    await waitFor(() => expect(get).toHaveBeenCalledWith("/api/attendance/leave"), { timeout: 8000 });
    expect(post).toHaveBeenCalledWith("/api/announcements/ann-1/ack");
  });

  it("reads once on the computer, from the same provider", async () => {
    isPhone.current = false;
    const Bell = () => <span>bell {useNotifications().totalUnread}</span>;
    mount("/", <Bell />);
    expect(await screen.findByText("bell 6")).toBeTruthy();
    expect(reads()).toBe(1);
  });
});
