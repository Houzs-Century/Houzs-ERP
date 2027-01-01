import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { AuthUser } from "../types";

const h = vi.hoisted(() => ({ paths: [] as string[], listFails: false }));

vi.mock("../components/keptAnswers/KeptAnswersPanel", () => ({ KeptAnswersPanel: () => null }));
vi.mock("../vendor/scm/lib/authed-fetch", async (original) => ({
  ...(await original<typeof import("../vendor/scm/lib/authed-fetch")>()),
  authedFetch: async (path: string) => {
    h.paths.push(path);
    if (path.startsWith("/mfg-sales-orders?")) {
      if (h.listFails) throw Object.assign(new Error("refused"), { status: 403 });
      return { salesOrders: [{ doc_no: "SAMPLE-2", debtor_name: "Sample Two", status: "CONFIRMED" }, { doc_no: "SAMPLE-1", debtor_name: "Sample One", status: "CONFIRMED" }], total: 2 };
    }
    if (path.startsWith("/mfg-sales-orders/list-mrp-enrichment")) return { enrichment: {} };
    return { jobs: [] };
  },
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 7, email: "rep@example.com", name: "Rep", permissions: [] }, can: () => false, pageAccess: () => "view" }),
}));

import { queryClient } from "../lib/queryClient";
import { savePhonePlace } from "../lib/phonePlace";
import { ConfirmProvider } from "../vendor/scm/components/ConfirmDialog";
import { NotifyProvider } from "../vendor/scm/components/NotifyDialog";
import { OPENING_VIEW, ordersListQuery } from "./ordersList";
import { MobileSalesOrders, startOrders, startOrdersCodeIfSeen } from "./ordersStart";

const LIST = "/mfg-sales-orders?page=0&pageSize=30&sort=so_date%3Adesc&lines=0";
const STOCK = "/mfg-sales-orders/list-mrp-enrichment?docNos=SAMPLE-1%2CSAMPLE-2";
const rep: AuthUser = {
  id: 7,
  email: "rep@example.com",
  name: "Rep",
  role_id: 5,
  role_name: "Rep",
  status: "active",
  permissions: [],
  scm_l2_configured: true,
  page_access: { "scm.sales.orders": "view" },
};
const settled = async () => {
  vi.useFakeTimers();
  await vi.advanceTimersByTimeAsync(20);
  vi.useRealTimers();
};
const start = async (user: AuthUser | null) => {
  await startOrders(Promise.resolve(user));
  await settled();
};

beforeEach(() => {
  h.paths.length = 0;
  h.listFails = false;
  queryClient.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the early start of the phone Orders", () => {
  it("asks for the first orders and their stock figures before the page is drawn, and the page joins both", async () => {
    await start(rep);
    expect(h.paths).toEqual([LIST, STOCK]);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <NotifyProvider><ConfirmProvider>
            <MobileSalesOrders onScan={() => {}} onOpen={() => {}} onNew={() => {}} />
          </ConfirmProvider></NotifyProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findAllByText("Sample One");
    await waitFor(() => expect(h.paths.some((path) => path.startsWith("/scan-so/jobs"))).toBe(true));
    await settled();
    expect(h.paths.filter((path) => path === LIST)).toHaveLength(1);
    expect(h.paths.filter((path) => path.includes("list-mrp-enrichment"))).toEqual([STOCK]);
  });

  it.each<[string, AuthUser | null]>([
    ["nobody is signed in", null],
    ["the app opens on another tab", { ...rep, page_access: { "projects.calendar": "view" } }],
    ["the password must be changed first", { ...rep, password_change_required: true }],
  ])("asks for no orders when %s", async (_why, user) => {
    await start(user);
    expect(h.paths.filter((path) => path.startsWith("/mfg-sales-orders"))).toEqual([]);
  });

  it("asks for nothing when a version reload puts another screen back", async () => {
    savePhonePlace({ tab: "service", screen: { t: "tab" } }, "/", "7:null");
    await start(rep);
    expect(h.paths).toEqual([]);
  });

  it("leaves a filtered address to the page", async () => {
    window.history.replaceState(null, "", "/?status=draft");
    await start(rep);
    expect(h.paths).toEqual([]);
  });

  it("asks for no stock figures when the list is refused, even with last visit's copy on the phone", async () => {
    h.listFails = true;
    queryClient.setQueryData(ordersListQuery(OPENING_VIEW).queryKey, { pages: [{ salesOrders: [{ doc_no: "SAMPLE-9" }] }], pageParams: [0] }, { updatedAt: 1 });
    await start(rep);
    expect(h.paths).toEqual([LIST]);
  });

  it("fetches the code before the person is named only on a phone that holds their last list", () => {
    const preload = vi.spyOn(MobileSalesOrders, "preload").mockResolvedValue(undefined);
    startOrdersCodeIfSeen();
    expect(preload).not.toHaveBeenCalled();
    queryClient.setQueryData(ordersListQuery(OPENING_VIEW).queryKey, { pages: [], pageParams: [] }, { updatedAt: 1 });
    startOrdersCodeIfSeen();
    expect(preload).toHaveBeenCalledTimes(1);
    expect(h.paths).toEqual([]);
  });
});
