import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiGet, apiPost } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

vi.mock("../components/keptAnswers/KeptAnswersPanel", () => ({ KeptAnswersPanel: () => null }));
vi.mock("../api/client", () => ({
  api: { get: apiGet, post: apiPost, patch: vi.fn(), del: vi.fn(), put: vi.fn(), fetchBlobUrl: vi.fn() },
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 9, name: "Zoe", position_name: "Operation Executive" }, can: () => true, pageAccess: {} }),
}));
vi.mock("../auth/salesAccess", () => ({ isSalesStaff: () => false, isSalesNonDirector: () => false }));
vi.mock("../auth/capabilities", () => ({ capability: () => true }));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => async () => {} }));
vi.mock("../vendor/scm/components/ChoiceDialog", () => ({ useChoice: () => async () => null }));
vi.mock("../lib/assrAttachmentUpload", () => ({ uploadAssrAttachment: vi.fn() }));
vi.mock("../lib/imagePipeline", () => ({ loadThumbFirst: vi.fn() }));

import { MobileServiceCase } from "./MobileServiceCase";

const FAILED = "Couldn't search the suppliers. This one may already be listed.";
const SUPPLIER = { creditor_code: "400-Z001", company_name: "ZZTEST Supplier" };

type Answer = { results: (typeof SUPPLIER)[] };
let caseSupplier: Record<string, unknown> = {};
let search: (term: string) => Promise<Answer>;

function answer(url: string): unknown {
  if (url.startsWith("/api/assr/creditors/search")) return search(new URLSearchParams(url.split("?")[1]).get("q") ?? "");
  if (url.startsWith("/api/assr/lookups/")) return { data: [] };
  if (url.startsWith("/api/assr/lookup-items/")) return { items: [] };
  if (url.startsWith("/api/assr/so-cases/")) return { cases: [] };
  if (url === "/api/assr/people") return { people: [] };
  if (url.startsWith("/api/assr/41")) {
    return {
      case: {
        id: 41,
        assr_no: "ZZASSR-41",
        customer_name: "ZZTEST Customer",
        stage: "pending_solution",
        status: "open",
        priority: "normal",
        created_at: "2026-08-14T02:00:00Z",
        complained_date: "2026-08-14",
        ...caseSupplier,
      },
      items: [],
      attachments: [],
      activity: [],
      logistics: null,
      related_pos: [],
      stage_history: [],
      service_categories: [],
    };
  }
  return {};
}

async function openPicker(button = "Set supplier") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MobileServiceCase onBack={() => {}} startNew={false} opened={{ id: 41, backLabel: "Cases" }} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Info" }));
  fireEvent.click(await screen.findByRole("button", { name: button }));
}
const type = (text: string) => {
  fireEvent.change(screen.getByPlaceholderText("Search supplier name or code…"), { target: { value: text } });
};
const addButton = () => screen.queryByRole("button", { name: "+ New supplier" });

beforeEach(() => {
  apiGet.mockReset();
  apiPost.mockReset();
  apiPost.mockResolvedValue({ ok: true });
  apiGet.mockImplementation(async (url: string) => answer(url));
  caseSupplier = {};
  search = () => Promise.resolve({ results: [] });
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

describe("the phone service case's supplier search", () => {
  it("says it could not search, and does not offer a new supplier", async () => {
    search = () => Promise.reject(new Error("503"));
    await openPicker();
    type("ZZTEST");
    expect((await screen.findByRole("alert")).textContent).toBe(FAILED);
    expect(screen.queryByText("No suppliers match.")).toBeNull();
    expect(addButton()).toBeNull();
  });

  it("Retry searches the same words again and brings the supplier", async () => {
    const asked: string[] = [];
    search = (term) => {
      asked.push(term);
      return Promise.reject(new Error("503"));
    };
    await openPicker();
    type("ZZTEST");
    await waitFor(() => expect(asked).toContain("ZZTEST"));
    const retry = await screen.findByRole("button", { name: "Retry" });
    asked.length = 0;
    search = (term) => {
      asked.push(term);
      return Promise.resolve({ results: [SUPPLIER] });
    };
    fireEvent.click(retry);
    expect(await screen.findByText("ZZTEST Supplier")).toBeTruthy();
    expect(asked).toEqual(["ZZTEST"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(addButton()).toBeTruthy();
  });

  it("keeps the message while Retry is running, and after it fails again", async () => {
    search = () => Promise.reject(new Error("503"));
    await openPicker();
    const retry = await screen.findByRole("button", { name: "Retry" });
    let fail: (e: Error) => void = () => {};
    search = () => new Promise((_, reject) => { fail = reject; });
    fireEvent.click(retry);
    expect(await screen.findByRole("button", { name: "Retrying…" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(FAILED);
    expect(addButton()).toBeNull();
    fail(new Error("503"));
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("No suppliers match.")).toBeNull();
  });

  it("says it is searching until the answer comes", async () => {
    let give: (a: Answer) => void = () => {};
    search = () => new Promise((resolve) => { give = resolve; });
    await openPicker();
    expect(await screen.findByText("Searching…")).toBeTruthy();
    expect(screen.queryByText("No suppliers match.")).toBeNull();
    expect(addButton()).toBeNull();
    give({ results: [SUPPLIER] });
    expect(await screen.findByText("ZZTEST Supplier")).toBeTruthy();
    expect(screen.queryByText("Searching…")).toBeNull();
  });

  it("does not leave the last words' suppliers up while the new words are searched", async () => {
    search = (term) => (term ? new Promise(() => {}) : Promise.resolve({ results: [SUPPLIER] }));
    await openPicker();
    expect(await screen.findByText("ZZTEST Supplier")).toBeTruthy();
    type("other");
    expect(screen.getByText("Searching…")).toBeTruthy();
    expect(screen.queryByText("ZZTEST Supplier")).toBeNull();
    expect(addButton()).toBeNull();
  });

  it("still says no suppliers match, with a new supplier to add, when the search worked", async () => {
    await openPicker();
    type("nobody");
    expect(await screen.findByText("No suppliers match.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(addButton()!);
    expect(screen.getByPlaceholderText("Supplier name *")).toBeTruthy();
  });

  it("says it could not search when the phone has no signal", async () => {
    await openPicker();
    expect(await screen.findByText("No suppliers match.")).toBeTruthy();
    onlineManager.setOnline(false);
    search = () => Promise.reject(new TypeError("Failed to fetch"));
    type("ZZTEST");
    expect((await screen.findByRole("alert")).textContent).toBe(FAILED);
    expect(addButton()).toBeNull();
  });

  it("sets the picked supplier on the case", async () => {
    search = () => Promise.resolve({ results: [SUPPLIER] });
    await openPicker();
    fireEvent.click(await screen.findByText("ZZTEST Supplier"));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/assr/41/set-creditor", { creditor_code: "400-Z001" }));
  });

  it("keeps Unlink when the search failed", async () => {
    caseSupplier = { creditor_code: "400-Z001", creditor_name: "ZZTEST Supplier" };
    search = () => Promise.reject(new Error("503"));
    await openPicker("Change");
    expect((await screen.findByRole("alert")).textContent).toBe(FAILED);
    fireEvent.click(screen.getByRole("button", { name: "Unlink" }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/assr/41/set-creditor", { creditor_code: null }));
  });
});
