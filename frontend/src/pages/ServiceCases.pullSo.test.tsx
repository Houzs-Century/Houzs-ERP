import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../api/client", async (orig) => ({
  ...(await orig<typeof import("../api/client")>()),
  api: { get: h.get, post: h.post, fetchBlobUrl: vi.fn(async (p: string) => `blob:${p}`) },
}));
vi.mock("../auth/AuthContext", async (orig) => ({
  ...(await orig<typeof import("../auth/AuthContext")>()),
  useAuth: () => ({ user: { id: 1, permissions: ["*"] }, can: () => true, canAny: () => true, pageAccess: () => "full" }),
}));
vi.mock("../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn(async () => true) }) }));

import { ServiceCases } from "./ServiceCases";

const order = { doc_no: "SO-003743", ref: null, debtor_name: "Acme Sdn Bhd", phone: null, doc_date: "2024-11-26", sales_agent: null };
let inList: boolean;

beforeEach(() => {
  inList = false;
  h.get.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/assr/search-so")) return { results: inList ? [order] : [] };
    if (url.startsWith("/api/assr/lookup-items/")) return { items: [{ item_code: "MATTRESS-Q", item_description: "Queen mattress", qty: 1 }] };
    if (url.startsWith("/api/assr/so-cases/")) return { cases: [] };
    return { data: [], fields: [] };
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function pressPull() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/assr?new=1"]}><ServiceCases /></MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByPlaceholderText("SO #, reference, or customer name…"), { target: { value: "SO-003743" } });
  fireEvent.click(await screen.findByRole("button", { name: "Pull SO-003743 from AutoCount" }));
}

describe("a new case for an old order that is not in the list", () => {
  it("is filled from the order the pull brought in", async () => {
    h.post.mockImplementation(async () => { inList = true; return { ok: true, region: "WEST", mirrored: { doc_no: "SO-003743" } }; });
    await pressPull();
    expect(await screen.findByText("Queen mattress")).toBeTruthy();
    expect(screen.getByText("Acme Sdn Bhd")).toBeTruthy();
    expect(h.post).toHaveBeenCalledWith("/api/assr/resync-so/SO-003743");
  });

  it.each([502, 503])("says AutoCount could not be reached when the pull answers %s", async (status) => {
    h.post.mockRejectedValue(Object.assign(new Error("x"), { status }));
    await pressPull();
    expect(await screen.findByText("Couldn't reach AutoCount — try again.")).toBeTruthy();
    expect(screen.queryByText(/switched off/)).toBeNull();
  });
});
