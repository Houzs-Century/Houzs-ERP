import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationBell } from "./NotificationBell";

/* ────────────────────────────────────────────────────────────────────────────
   NotificationBell × system notices (owner 2026-08-08, "为什么一直有这个").

   Machine-generated notices (scan results, service-case assignments) no longer
   ride the pop-up banner — the desktop home for them is THIS bell, reading the
   /banner?scope=system slice the mobile bell already reads. These tests pin
   the delivery contract: an un-acked system notice is listed and counted, an
   acked one is not counted, and Mark read records the same POST /:id/ack the other
   surfaces record and settles the row immediately.
   ──────────────────────────────────────────────────────────────────────────── */

const { apiGet, apiPost, activeCo } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  activeCo: { value: null as number | null },
}));

vi.mock("../lib/activeCompany", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/activeCompany")>()),
  getActiveCompanyId: () => activeCo.value,
}));

vi.mock("../api/client", () => ({
  api: { get: apiGet, post: apiPost },
}));

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 505 }, can: () => true }),
}));

vi.mock("../lib/storageIdentity", () => ({ identityStorageKey: () => null }));

const SYSTEM_PAYLOAD = {
  success: true,
  data: [
    {
      id: "ann-case",
      title: "New service case ASSR/HC/2608/001",
      body: "A new service case has been created and assigned to your team.",
      createdAt: new Date().toISOString(),
      remindedAt: null,
      source: "service_case",
    },
    {
      id: "ann-acked",
      title: "Sales order saved",
      body: "Already read on the phone.",
      createdAt: new Date().toISOString(),
      remindedAt: null,
      source: "scan",
    },
  ],
  ackedIds: ["ann-acked"],
};

vi.mock("../hooks/useNotifications", () => ({
  useNotifications: () => ({
    feed: [],
    unreadByProject: {},
    totalUnread: 3,
    loading: false,
    loadFailed: false,
    reload: vi.fn(),
    markAllRead: vi.fn(async () => ({ ok: 0, failed: 0 })),
    pointsBalance: 0,
    giftingBalance: 0,
    currentStreak: 0,
  }),
}));

vi.mock("react-router-dom", () => ({
  Link: ({ children, ...props }: { children?: unknown } & Record<string, unknown>) => (
    <a {...(props as Record<string, never>)}>{children as never}</a>
  ),
}));

vi.mock("./Avatar", () => ({ Avatar: () => null }));

const withRequest = () =>
  apiGet.mockImplementation((url: string) =>
    Promise.resolve(url.includes("scope=system")
      ? { ...SYSTEM_PAYLOAD, data: [...SYSTEM_PAYLOAD.data, { ...SYSTEM_PAYLOAD.data[0], id: "ann-ask", title: "SO amendment ZZTEST-A1 needs approval", source: "so_amendment" }] }
      : { success: true, data: [], ackedIds: [] }),
  );

async function openBell() {
  fireEvent.click(screen.getByRole("button", { name: /Notifications/ }));
  await screen.findByRole("region", { name: "Updates" });
}

function renderBell() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <NotificationBell collapsed={false} />
    </QueryClientProvider>,
  );
}

describe("NotificationBell — system notices section", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiGet.mockImplementation((url: string) =>
      url.includes("scope=system")
        ? Promise.resolve(SYSTEM_PAYLOAD)
        : Promise.resolve({ success: true, data: [], ackedIds: [] }),
    );
    apiPost.mockResolvedValue({ success: true });
  });

  afterEach(() => {
    cleanup();
  });

  it("lists a new case under Updates and leaves the red number to requests", async () => {
    renderBell();
    await openBell();
    expect(apiGet).toHaveBeenCalledWith("/api/announcements/banner?scope=system");
    const updates = screen.getByRole("region", { name: "Updates" });
    expect(await within(updates).findByText("New service case ASSR/HC/2608/001")).toBeTruthy();
    expect(within(updates).getByText("1 new")).toBeTruthy();
    expect(screen.getByText("Nothing to do")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
  });

  it("counts a request, and Mark updates read leaves it alone", async () => {
    withRequest();
    renderBell();
    await waitFor(() => expect(screen.getByRole("button", { name: "Notifications · 1 to do" })).toBeTruthy());
    await openBell();
    const todo = screen.getByRole("region", { name: "To do" });
    expect(within(todo).getByText("SO amendment ZZTEST-A1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Mark updates read" }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/announcements/ann-case/ack"));
    expect(apiPost).not.toHaveBeenCalledWith("/api/announcements/ann-ask/ack");
    expect(screen.getByRole("button", { name: "Notifications · 1 to do" })).toBeTruthy();
  });

  it("opening an approval records it as opened and keeps it in the red number", async () => {
    const ask = { ...SYSTEM_PAYLOAD.data[0], id: "ann-amd", title: "SO amendment ZZTEST-A1 needs approval", source: "so_amendment",
      approval: { kind: "so", state: "waiting", by: null, byMe: false, at: null, companyId: 1, docId: "amd-1", docNo: "ZZTEST-SO-1" } };
    const acked: string[] = [];
    apiGet.mockImplementation((url: string) => Promise.resolve(url.includes("scope=system") ? { success: true, data: [ask], ackedIds: [...acked] } : { success: true, data: [], ackedIds: [] }));
    apiPost.mockImplementation((url: string) => { acked.push(url.split("/")[3]!); return Promise.resolve({ success: true }); });
    renderBell();
    await openBell();
    const link = await screen.findByRole("link", { name: "Open" }).catch(() => screen.getByText("Open"));
    fireEvent.click(link);
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/announcements/ann-amd/ack"));
    expect(screen.getByRole("button", { name: "Notifications · 1 to do" })).toBeTruthy();
    await openBell();
    expect(await screen.findByText("You opened this. Not decided yet.")).toBeTruthy();
  });

  it("says so and brings the request back when Mark read fails", async () => {
    withRequest();
    apiPost.mockRejectedValue(new Error("down"));
    renderBell();
    await openBell();
    fireEvent.click(await screen.findByRole("button", { name: /^Mark read/ }));
    expect(await screen.findByText(/could not be marked as read/)).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: "Notifications · 1 to do" })).toBeTruthy());
  });

  it("does not claim there is nothing when a source failed", async () => {
    apiGet.mockImplementation((url: string) =>
      url.includes("scope=system") ? Promise.reject(new Error("down")) : Promise.resolve({ success: true, data: [], ackedIds: [] }),
    );
    renderBell();
    await openBell();
    expect(await screen.findByText("Some notifications could not be loaded.")).toBeTruthy();
    expect(screen.queryByText("Nothing to do")).toBeNull();
    expect(screen.queryByText("No updates yet")).toBeNull();
  });
});

/* Remind approver (owner 2026-11-03): the note a preparer sends about a checked
   payment voucher lands here, and clicking it opens the voucher. */
describe("NotificationBell — a payment voucher reminder opens its voucher", () => {
  const REMINDERS = {
    success: true,
    data: [
      {
        id: "ann-pv",
        title: "Carrie Ong asks you to approve HCPV-2610-001 · Freight Co · RM 500.00",
        body: "Checked by Siti on 2026/10/29. Open it to approve & post.",
        createdAt: new Date().toISOString(),
        remindedAt: null,
        source: "pv_approval:1:pv-1",
      },
      {
        id: "ann-pv-2990",
        title: "Carrie Ong asks you to approve 2 payment vouchers · RM 623.45",
        body: "2990PV-2610-001 · Freight Co · RM 500.00",
        createdAt: new Date().toISOString(),
        remindedAt: null,
        source: "pv_approval:2",
      },
    ],
    ackedIds: [],
  };

  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiGet.mockImplementation((url: string) =>
      url.includes("scope=system")
        ? Promise.resolve(REMINDERS)
        : Promise.resolve({ success: true, data: [], ackedIds: [] }),
    );
    apiPost.mockResolvedValue({ success: true });
    activeCo.value = 1;
  });

  afterEach(() => {
    cleanup();
    activeCo.value = null;
  });

  it("in this company the title links to the voucher, and opening it marks the note read", async () => {
    renderBell();
    await openBell();
    const link = (await screen.findByText(/asks you to approve HCPV-2610-001/)).closest("a");
    expect(screen.getAllByText("Payment voucher")).toHaveLength(2);
    expect(link?.getAttribute("to")).toBe("/scm/payment-vouchers/pv-1");
    fireEvent.click(link!);
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith("/api/announcements/ann-pv/ack"),
    );
  });

  it("another company's vouchers open in a new window on that company", async () => {
    renderBell();
    await openBell();
    const link = (await screen.findByText(/approve 2 payment vouchers/)).closest("a");
    expect(link?.getAttribute("href")).toBe("/scm/payment-vouchers?status=CHECKED&company=2");
    expect(link?.getAttribute("target")).toBe("_blank");
  });
});
