import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock("../vendor/scm/lib/authed-fetch", async (orig) => ({ ...(await orig<object>()), authedFetch }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: { id: 9 }, can: () => true }) }));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => vi.fn(), usePrompt: () => vi.fn() }));

import { MobilePaymentRequests } from "./MobilePaymentRequests";

const FAILED = "Couldn't load the bill. One may already be attached.";
const NONE = "No bill attached yet.";
const REQUEST = {
  id: "pr-1", request_no: "ZZPRQ-1", requested_by: 2, requested_by_name: "ZZTEST Requester", payee_name: "ZZTEST Supplier",
  amount_sen: 120_000, due_date: "2026-12-31", purpose: "ZZTEST purpose", project_id: null, bank_name: "ZZTEST Bank",
  bank_account_no: "000000", bank_account_name: null, status: "SUBMITTED", stage: "SUBMITTED", pv_id: null, finance_note: null,
  decided_by: null, decided_at: null, created_at: "2026-12-31T02:00:00Z", updated_at: "2026-12-31T02:00:00Z", voucher: null, invoice: null,
  bill_no: "ZZBILL-1", bill_date: "2026-12-31",
};
const FILE = { id: "f-1", file_name: "zztest-bill.pdf" };
const refused = () => Promise.reject(Object.assign(new Error("ZZTEST could not load"), { status: 403 }));

let request: Record<string, unknown>;
let files: () => Promise<unknown>;

beforeEach(() => {
  request = REQUEST;
  files = () => Promise.resolve({ files: [] });
  authedFetch.mockReset();
  authedFetch.mockImplementation((path: string) => {
    if (path === "/payment-requests/pr-1/files") return files();
    if (path === "/payment-requests/pr-1") return Promise.resolve({ request, finance: true });
    if (path.startsWith("/payment-requests")) return Promise.resolve({ requests: [request], finance: true, mayRaise: true, hasEvents: false });
    return Promise.resolve({});
  });
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const openRequest = async ({ offline = false } = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["payment-request", "pr-1"], { request, finance: true });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter><MobilePaymentRequests onBack={vi.fn()} /></MemoryRouter>
    </QueryClientProvider>,
  );
  const row = await screen.findByText("ZZTEST Supplier");
  if (offline) onlineManager.setOnline(false);
  fireEvent.click(row);
  await screen.findByText("Requested by");
};

describe("Payment request on the phone when the bill did not load", () => {
  it("says so, and not that no bill is attached", async () => {
    files = refused;
    await openRequest();
    expect((await screen.findByRole("alert")).textContent).toBe(FAILED);
    expect(screen.queryByText(NONE)).toBeNull();
  });

  it("Retry reads it again and lists the bill", async () => {
    files = refused;
    await openRequest();
    const retry = await screen.findByRole("button", { name: "Retry" });
    files = () => Promise.resolve({ files: [FILE] });
    fireEvent.click(retry);
    expect(await screen.findByText("zztest-bill.pdf")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says it is loading while the bill is being read", async () => {
    files = () => new Promise(() => {});
    await openRequest();
    expect(await screen.findByText("Loading…")).toBeTruthy();
    expect(screen.queryByText(NONE)).toBeNull();
  });

  it("says so when there is no connection to read it", async () => {
    await openRequest({ offline: true });
    expect((await screen.findByRole("alert")).textContent).toBe(FAILED);
    expect(screen.queryByText(NONE)).toBeNull();
  });

  it("a refund request says the files did not load", async () => {
    request = { ...REQUEST, refund_source_doc_no: "ZZSO-1" };
    files = refused;
    await openRequest();
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't load the files. Some may already be attached.");
  });

  it("still says no bill is attached when the list loaded empty", async () => {
    await openRequest();
    expect(await screen.findByText(NONE)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
