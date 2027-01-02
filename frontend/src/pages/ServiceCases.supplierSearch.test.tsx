import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../api/client", async (orig) => ({
  ...(await orig<object>()),
  api: { get: h.get, post: h.post, fetchBlobUrl: vi.fn() },
}));
vi.mock("../auth/AuthContext", async (orig) => ({
  ...(await orig<object>()),
  useAuth: () => ({ user: { id: 1, permissions: ["*"] }, can: () => true, canAny: () => true, pageAccess: () => "full" }),
}));
vi.mock("../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));

import { ServiceCaseDetail } from "./ServiceCases";

const FAILED = "Couldn't search the suppliers. This one may already be listed.";
const SUPPLIER = { creditor_code: "400-Z001", company_name: "ZZTEST Supplier", phone1: null };
type Answer = { results: (typeof SUPPLIER)[] };
const refused = () => Promise.reject(new Error("503"));
let search: (term: string) => Promise<Answer>;
let caseSupplier: Record<string, unknown>;

beforeEach(() => {
  search = () => Promise.resolve({ results: [] });
  caseSupplier = {};
  h.post.mockResolvedValue({ ok: true });
  h.get.mockImplementation((url: string) => {
    const at = new URL(url, "http://zztest.local");
    if (at.pathname === "/api/assr/creditors/search") return search(at.searchParams.get("q") ?? "");
    if (at.pathname === "/api/assr/41") {
      return Promise.resolve({
        case: { id: 41, assr_no: "ZZASSR-41", customer_name: "ZZTEST Customer", stage: "pending_solution", status: "open", priority: "normal", created_at: "2026-12-16T02:00:00Z", ...caseSupplier },
        items: [], attachments: [], activity: [], logistics: null, related_pos: [], stage_history: [],
      });
    }
    return Promise.resolve({ data: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  onlineManager.setOnline(true);
});

async function openPicker(button = "Set manually") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/assr/41"]}>
        <Routes><Route path="/assr/:id" element={<ServiceCaseDetail />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: button }));
}
const type = (text: string) => fireEvent.change(screen.getByPlaceholderText("Search supplier name or code…"), { target: { value: text } });
const addButton = () => screen.queryByRole("button", { name: "+ New supplier" });

describe("the supplier search on a service case", () => {
  it("says it could not search, and does not offer a new supplier", async () => {
    search = refused;
    await openPicker();
    expect(await screen.findByText(FAILED)).toBeTruthy();
    expect(screen.queryByText("No suppliers match.")).toBeNull();
    expect(addButton()).toBeNull();
  });

  it("says the same when there is no connection", async () => {
    await openPicker();
    expect(await screen.findByText("No suppliers match.")).toBeTruthy();
    onlineManager.setOnline(false);
    search = () => Promise.reject(new TypeError("Failed to fetch"));
    type("ZZTEST");
    expect(await screen.findByText(FAILED)).toBeTruthy();
    expect(addButton()).toBeNull();
  });

  it("Try again searches the same words again and brings the supplier", async () => {
    const asked: string[] = [];
    search = refused;
    await openPicker();
    type("ZZTEST");
    const again = await screen.findByRole("button", { name: "Try again" });
    search = (term) => {
      asked.push(term);
      return Promise.resolve({ results: [SUPPLIER] });
    };
    fireEvent.click(again);
    expect(await screen.findByText("ZZTEST Supplier")).toBeTruthy();
    expect(asked).toEqual(["ZZTEST"]);
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(addButton()).toBeTruthy();
  });

  it("offers no new supplier while it is searching", async () => {
    let give: (a: Answer) => void = () => {};
    search = () => new Promise((resolve) => { give = resolve; });
    await openPicker();
    expect(await screen.findByText("Searching…")).toBeTruthy();
    expect(addButton()).toBeNull();
    await waitFor(() => expect(h.get).toHaveBeenCalledWith("/api/assr/creditors/search?q="));
    give({ results: [SUPPLIER] });
    expect(await screen.findByText("ZZTEST Supplier")).toBeTruthy();
    expect(addButton()).toBeTruthy();
  });

  it("an older answer that comes late does not replace the newer one", async () => {
    let late: (a: Answer) => void = () => {};
    search = (term) => (term === "old" ? new Promise((resolve) => { late = resolve; }) : Promise.resolve({ results: [SUPPLIER] }));
    await openPicker();
    type("old");
    await waitFor(() => expect(h.get).toHaveBeenCalledWith("/api/assr/creditors/search?q=old"));
    type("ZZTEST");
    expect(await screen.findByText("ZZTEST Supplier")).toBeTruthy();
    await act(async () => {
      late({ results: [{ ...SUPPLIER, creditor_code: "400-Z009", company_name: "ZZTEST Old" }] });
      await Promise.resolve();
    });
    expect(screen.queryByText("ZZTEST Old")).toBeNull();
    expect(screen.getByText("ZZTEST Supplier")).toBeTruthy();
  });

  it("still says no suppliers match, with a new supplier to add, when the search worked", async () => {
    await openPicker();
    expect(await screen.findByText("No suppliers match.")).toBeTruthy();
    fireEvent.click(addButton()!);
    expect(screen.getByPlaceholderText("Supplier name *")).toBeTruthy();
  });

  it("sets the picked supplier, and keeps Unlink when the search failed", async () => {
    caseSupplier = { creditor_code: "400-Z002", creditor_name: "ZZTEST Now" };
    search = () => Promise.resolve({ results: [SUPPLIER] });
    await openPicker("Change");
    fireEvent.click(await screen.findByText("ZZTEST Supplier"));
    await waitFor(() => expect(h.post).toHaveBeenCalledWith("/api/assr/41/set-creditor", { creditor_code: "400-Z001" }));
    search = refused;
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    expect(await screen.findByText(FAILED)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unlink current" }));
    await waitFor(() => expect(h.post).toHaveBeenCalledWith("/api/assr/41/set-creditor", { creditor_code: null }));
  });
});
