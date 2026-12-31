import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiGet, apiPost, notify, prompt } = vi.hoisted(() => ({
  apiGet: vi.fn(), apiPost: vi.fn(), notify: vi.fn(), prompt: vi.fn(),
}));
vi.mock("../api/client", () => ({
  api: { get: apiGet, post: apiPost, patch: vi.fn(), del: vi.fn(), put: vi.fn(), fetchBlobUrl: vi.fn() },
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    user: { id: 9, name: "ZZTEST Sales", department_name: "Sales", page_access: {} },
    can: () => false,
    pageAccess: (page: string) => (page === "sales" ? "partial" : "none"),
  }),
}));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => notify }));
vi.mock("../vendor/scm/components/PromptDialog", () => ({ usePrompt: () => prompt }));
vi.mock("../vendor/scm/components/ChoiceDialog", () => ({ useChoice: () => async () => null }));

import { MobilePMS } from "./MobilePMS";

const NO_ACCESS = "You don't have access to see the recorded sales.";
const NONE = "No sales recorded.";
const line = { id: -5, kind: "income", category: "sales", description: "Quick log · ZZTEST-1", amount: 500, source: "sales_entry" };

let access: Record<string, unknown> | undefined;
let lines: unknown[];

beforeEach(() => {
  access = { level: "full", pms: { canFinancial: false } };
  lines = [];
  for (const f of [apiGet, apiPost, notify, prompt]) f.mockReset();
  notify.mockResolvedValue(undefined);
  apiPost.mockResolvedValue({ id: 5 });
  prompt.mockResolvedValueOnce("500").mockResolvedValueOnce("ZZTEST-1");
  apiGet.mockImplementation(async (path: string) => {
    if (path !== "/api/projects/157") return { data: [], people: [], photos: [], lorries: [] };
    return {
      project: {
        id: 157, code: "ZZ-157", name: "ZZTEST Fair", stage: "confirmed", status: "active", brand: "ZZTEST",
        start_date: "2026-08-01", end_date: "2026-08-05", pic_id: null, pic_name: null, pic_phone: null,
      },
      checklist: [], sections: [], section_progress: [], activity: [], trips: [], attachments: [],
      checklist_attachments: [], checklist_comments: [], finance_lines: lines, finance: null, sales_attendees: [],
      _access: access,
    };
  });
});
afterEach(cleanup);

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobilePMS initialProjectId={157} />
    </QueryClientProvider>,
  );
const salesSent = () => apiPost.mock.calls.filter(([path]) => path === "/api/sales/entries").map(([, body]) => body);
const logSale = async () => userEvent.click(await screen.findByRole("button", { name: "+ Log sale" }));

describe("phone project, Sales entries for someone who may log a sale but not see the money", () => {
  it("says the list is hidden, not that there are no sales", async () => {
    mount();
    expect(await screen.findByText(NO_ACCESS)).toBeTruthy();
    expect(screen.queryByText(NONE)).toBeNull();
  });

  it("says a logged sale is saved, with its amount", async () => {
    mount();
    await logSale();
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(salesSent()).toEqual([expect.objectContaining({ project_id: 157, amount: 500, ref_no: "ZZTEST-1" })]);
    expect(notify).toHaveBeenCalledWith({ title: "Sale saved", body: "RM 500.00 is recorded. You don't have access to see the list." });
  });

  it("never says saved when the server refused the sale", async () => {
    apiPost.mockRejectedValue(new Error("ZZTEST refused"));
    mount();
    await logSale();
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(notify).toHaveBeenCalledWith({ title: "Failed", body: "ZZTEST refused", tone: "error" });
  });

  it("sends and says nothing when the amount is cancelled", async () => {
    prompt.mockReset();
    prompt.mockResolvedValue(null);
    mount();
    await logSale();
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(salesSent()).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("phone project, Sales entries for everyone else", () => {
  it("with access, an empty list is really empty and a logged sale shows in it", async () => {
    access = { level: "full", pms: { canFinancial: true } };
    apiPost.mockImplementation(async () => { lines = [line]; return { id: 5 }; });
    mount();
    expect(await screen.findByText(NONE)).toBeTruthy();
    await logSale();
    expect(await screen.findByText("Quick log · ZZTEST-1")).toBeTruthy();
    expect(screen.queryByText(NO_ACCESS)).toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });

  it("when the permissions did not load, it does not blame the person's access", async () => {
    access = undefined;
    mount();
    expect(await screen.findByText(/couldn't load your permissions/)).toBeTruthy();
    expect(screen.queryByText(NO_ACCESS)).toBeNull();
  });
});
