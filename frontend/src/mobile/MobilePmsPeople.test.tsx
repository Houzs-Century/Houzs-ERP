import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiGet, apiPost, held } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(async () => ({})), held: new Set<string>() }));
vi.mock("../api/client", () => ({
  api: { get: apiGet, post: apiPost, patch: vi.fn(), del: vi.fn(), put: vi.fn(), fetchBlobUrl: vi.fn() },
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    user: { id: 9, name: "Zoe", page_access: {} },
    can: (p: string) => held.has(p),
    pageAccess: () => "none",
  }),
}));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => async () => {} }));
vi.mock("../vendor/scm/components/PromptDialog", () => ({ usePrompt: () => async () => null }));
vi.mock("../vendor/scm/components/ChoiceDialog", () => ({ useChoice: () => async () => null }));

import { MobilePMS } from "./MobilePMS";

const DETAIL = {
  project: {
    id: 157, code: "HZ-157", name: "Expo", stage: "confirmed", status: "active", brand: "HOUZS",
    start_date: "2026-08-01", end_date: "2026-08-05", pic_id: null, pic_name: null, pic_phone: null,
  },
  checklist: [], sections: [], section_progress: [], activity: [], trips: [], attachments: [],
  checklist_attachments: [], checklist_comments: [], finance_lines: [], finance: null, sales_attendees: [],
  _access: { level: "full", pms: { full: true, canEdit: true, canSetupDismantle: true } },
};

beforeEach(() => {
  held.clear();
  held.add("projects.write");
  apiGet.mockReset();
  apiGet.mockImplementation(async (path: string) => {
    if (path === "/api/projects/157") return DETAIL;
    if (path === "/api/projects/people") {
      return { people: [{ id: 21, name: "Sales Aina", department_name: "Sales", selectable: true }] };
    }
    if (path.startsWith("/api/users")) throw new Error("403");
    return { data: [], photos: [], lorries: [] };
  });
});
afterEach(cleanup);

const asked = () => apiGet.mock.calls.map((c) => String(c[0]));
const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobilePMS initialProjectId={157} />
    </QueryClientProvider>,
  );

describe("MobilePMS for someone without the members or lorry rights", () => {
  it("names the Sales colleagues for the PIC and asks for no lorries", async () => {
    mount();
    expect(await screen.findByRole("option", { name: "Sales Aina" })).toBeTruthy();
    await waitFor(() => expect(asked()).toContain("/api/fleet/staff"));
    expect(asked().filter((p) => p.startsWith("/api/users") || p === "/api/scm/lorries")).toEqual([]);
  });

  it("asks for lorries for a Supply Chain holder", async () => {
    held.add("scm.access");
    mount();
    await waitFor(() => expect(asked()).toContain("/api/scm/lorries"));
  });
});
