/* THE PHONE COULD NOT SWITCH COMPANY.
 *
 * The desktop top bar has had the CompanySwitcher since Phase 0c
 * (components/TopNavbar.tsx): an account granted more than one company picks
 * which one it is working in, and the pick persists + reloads so every request
 * carries the new X-Company-Id. The mobile app shipped WITHOUT it — an owner on
 * their phone was stuck in whichever company the backend defaulted to, with no
 * way to reach 2990 from HOUZS or back.
 *
 * MobileProfile now carries the same switcher, gated by the SAME rule as
 * desktop: hidden entirely until GET /api/companies returns more than one
 * company, and a switch confirms, persists via setActiveCompanyId, then hard-
 * reloads. All asserted here.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiGet, authUser, setActive, clearHandoffs, allowUnload, storedId } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  authUser: { current: null as unknown },
  setActive: vi.fn(),
  clearHandoffs: vi.fn(),
  allowUnload: vi.fn(),
  storedId: { current: null as number | null },
}));

vi.mock("../api/client", () => ({
  api: { get: apiGet, post: vi.fn(), patch: vi.fn(), del: vi.fn(), putBinary: vi.fn(), fetchBlobUrl: vi.fn() },
}));

vi.mock("../vendor/scm/components/ConfirmDialog", () => ({
  useConfirm: () => async () => true,
}));

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: authUser.current, reload: vi.fn(), logout: vi.fn(), can: () => true, pageAccess: {} }),
}));

vi.mock("./useAnnouncementUnread", () => ({ useAnnouncementUnread: () => 0 }));

vi.mock("../hooks/useToast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

vi.mock("../lib/activeCompany", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/activeCompany")>()),
  subscribeActiveCompany: () => () => {},
  getActiveCompanySnapshot: () => storedId.current,
  setActiveCompanyId: setActive,
}));

vi.mock("../lib/scmHandoffStorage", () => ({ clearAllScmHandoffs: clearHandoffs }));
vi.mock("../lib/leaveGuard", () => ({ allowNextUnload: allowUnload }));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MobileProfile } from "./MobileProfile";

afterEach(cleanup);

const reload = vi.fn();

beforeEach(() => {
  apiGet.mockReset();
  setActive.mockReset();
  clearHandoffs.mockReset();
  allowUnload.mockReset();
  reload.mockReset();
  storedId.current = null;

  // Backend resolves HOUZS (id 1) for this request; the pick store is empty.
  apiGet.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/companies"))
      return {
        companies: [
          { id: 1, code: "HOUZS", name: "Houzs Century" },
          { id: 2, code: "2990", name: "2990's Home" },
        ],
        activeCompanyId: 1,
        activeCompanyCode: "HOUZS",
      };
    if (path.startsWith("/api/users")) return { users: [] };
    if (path.startsWith("/api/scm/mfg-sales-orders/my-mtd")) return { mtd_orders: 0, mtd_sales_sen: 0 };
    if (path.startsWith("/api/assr/my-cases")) return { cases: [] };
    return {};
  });

  authUser.current = { id: 7, name: "Boss", email: "boss@example.com", role_name: "Owner", status: "active", profile_pic_r2_key: null };

  Object.defineProperty(window, "location", {
    configurable: true,
    value: { href: "http://localhost/", origin: "http://localhost", pathname: "/", search: "", hash: "", reload },
  });
});

const wrap = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MobileProfile onLogout={() => {}} />
    </QueryClientProvider>,
  );
};

describe("MobileProfile — company switch", () => {
  it("hides the switcher when the account has only one company", async () => {
    apiGet.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/companies"))
        return { companies: [{ id: 1, code: "HOUZS", name: "Houzs Century" }], activeCompanyId: 1, activeCompanyCode: "HOUZS" };
      if (path.startsWith("/api/users")) return { users: [] };
      if (path.startsWith("/api/scm/mfg-sales-orders/my-mtd")) return { mtd_orders: 0, mtd_sales_sen: 0 };
      if (path.startsWith("/api/assr/my-cases")) return { cases: [] };
      return {};
    });
    wrap();
    // Profile home has rendered …
    await screen.findByText("Personal details");
    // … but with a single company there is no Company section to switch with.
    expect(screen.queryByText("Company")).toBeNull();
  });

  it("shows the active company and switches to the other one", async () => {
    const user = userEvent.setup();
    wrap();

    // The home row shows the backend-resolved active company (HOUZS).
    const row = await screen.findByText("Houzs Century");

    // Into the sub-screen; both granted companies are listed.
    await user.click(row);
    const target = await screen.findByText("2990's Home");

    await user.click(target);

    // Same switch contract as desktop: persist the new company, then reload.
    await waitFor(() => expect(setActive).toHaveBeenCalledWith(2));
    expect(clearHandoffs).toHaveBeenCalled();
    expect(allowUnload).toHaveBeenCalled();
    expect(reload).toHaveBeenCalled();
  });
});
