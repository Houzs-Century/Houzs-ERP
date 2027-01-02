import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const { apiGet, sales } = vi.hoisted(() => ({ apiGet: vi.fn(), sales: { level: "full" } }));

vi.mock("../api/client", async (orig) => ({
  ...(await orig<typeof import("../api/client")>()),
  api: { get: apiGet, post: vi.fn(), patch: vi.fn(), del: vi.fn(), openHtml: vi.fn(), upload: vi.fn() },
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    user: { id: 1, name: "ZZTEST Director", permissions: ["*"], position_name: "Sales Director", department_name: "Sales", page_access: {} },
    can: () => true, canAny: () => true, canAll: () => true,
    pageAccess: (page: string) => (page === "sales" ? sales.level : "full"),
  }),
}));
vi.mock("../hooks/useToast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
  ToastProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../hooks/useDialog", () => ({
  useDialog: () => ({ confirm: async () => true, prompt: async () => null, alert: async () => {} }),
  DialogProvider: ({ children }: { children: ReactNode }) => children,
}));

import { ProjectDetail } from "./Projects";

const FAILED = "Couldn't load the sales entries. Some may already be recorded.";
const NONE = "No sales entries drafted here yet.";
const DRAFT_FIRST = "Draft your first sale";
const DETAIL = {
  project: {
    id: 157, code: "ZZ-157", name: "ZZTEST Fair", stage: "confirmed", status: "active", brand: "ZZTEST",
    event_type_id: null, start_date: "2026-10-15", end_date: "2026-10-18", archived_at: null, progress_pct: 40, duration_days: 4,
  },
  checklist: [], sections: [], section_progress: [], activity: [], trips: [], attachments: [],
  finance_lines: [], finance: null, sales_attendees: [],
  _access: { level: "full", pms: { canEdit: true, canFinancial: true } },
};
const entry = { id: 5, doc_no: "ZZSE-5", project_id: 157, customer_name: "ZZTEST Customer", ref_no: "ZZTEST-1", amount: 500, status: "draft", occurred_at: "2026-10-15", created_by: 1 };

let entries: (status: string) => unknown;
const answer = (rows: (typeof entry)[]) => ({
  data: rows,
  totals: { amount: 500 * rows.length, count: rows.length, by_status: { draft: rows.length, submitted: 0, pushed: 0 } },
});

beforeEach(() => {
  sales.level = "full";
  entries = () => answer([]);
  apiGet.mockReset();
  apiGet.mockImplementation(async (path: string) => {
    if (path === "/api/projects/157") return DETAIL;
    if (path.startsWith("/api/sales/entries?")) return entries(new URLSearchParams(path.split("?")[1]).get("status") ?? "");
    if (path.startsWith("/api/users")) return { users: [] };
    return { data: [] };
  });
});
afterEach(cleanup);

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/projects/157"]}>
        <Routes><Route path="/projects/:id" element={<ProjectDetail />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
const pick = async (status: string) => fireEvent.change(await screen.findByTitle("Filter status"), { target: { value: status } });
const entriesAsked = () => apiGet.mock.calls.filter(([p]) => String(p).startsWith("/api/sales/entries?")).length;

describe("project Sales entries that did not load", () => {
  it("says so, and does not ask for a first sale", async () => {
    entries = () => { throw new Error("ZZTEST refused"); };
    mount();
    expect(await screen.findByText(FAILED)).toBeTruthy();
    expect(screen.queryByText(NONE)).toBeNull();
    expect(screen.queryByText(DRAFT_FIRST)).toBeNull();
    expect(screen.queryByText("ZZTEST refused")).toBeNull();
  });

  it("Try again asks once more and shows the entries", async () => {
    entries = () => { throw new Error("ZZTEST refused"); };
    mount();
    const line = (await screen.findByText(FAILED)).closest("p");
    const before = entriesAsked();
    entries = () => answer([entry]);
    fireEvent.click(screen.getAllByRole("button", { name: "Try again" }).find((b) => line?.contains(b)) as HTMLElement);
    expect((await screen.findAllByText(/ZZTEST Customer/)).length).toBeGreaterThan(0);
    expect(entriesAsked()).toBe(before + 1);
    expect(screen.queryByText(FAILED)).toBeNull();
  });
});

describe("project Sales entries with a status picked", () => {
  it.each(["draft", "submitted", "pushed", "void"])("says only %s has none, and Show all brings the rest back", async (status) => {
    entries = (s) => answer(s ? [] : [entry]);
    mount();
    await screen.findAllByText(/ZZTEST Customer/);
    await pick(status);
    expect(await screen.findByText(`No ${status} sales entries.`)).toBeTruthy();
    expect(screen.queryByText(DRAFT_FIRST)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect((await screen.findAllByText(/ZZTEST Customer/)).length).toBeGreaterThan(0);
    expect((screen.getByTitle("Filter status") as HTMLSelectElement).value).toBe("");
  });

  it("someone who may only look can still press Show all", async () => {
    sales.level = "none";
    mount();
    await pick("submitted");
    fireEvent.click(await screen.findByRole("button", { name: "Show all" }));
    expect(await screen.findByText(NONE)).toBeTruthy();
    expect(screen.queryByText(DRAFT_FIRST)).toBeNull();
  });
});

describe("project Sales entries that are really empty", () => {
  it("still offers the first sale", async () => {
    mount();
    expect(await screen.findByText(NONE)).toBeTruthy();
    expect(screen.getByRole("button", { name: DRAFT_FIRST })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(FAILED)).toBeNull());
  });
});
