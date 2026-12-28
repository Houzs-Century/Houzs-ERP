import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const { detailBody } = vi.hoisted(() => ({ detailBody: { current: null as unknown } }));

vi.mock("../vendor/scm/lib/authed-fetch", async (orig) => ({
  ...(await orig<typeof import("../vendor/scm/lib/authed-fetch")>()),
  authedFetch: vi.fn((path: string, init?: { method?: string }) => {
    if (path === "/mfg-sales-orders/validate") return Promise.resolve({ problems: [] });
    if (/\/mfg-sales-orders\/[^/?]+\/payments$/.test(path)) return Promise.resolve({ payments: [] });
    if (/\/mfg-sales-orders\/[^/?]+$/.test(path) && init?.method === "PATCH") return Promise.resolve({ ok: true, version: 4 });
    if (/\/mfg-sales-orders\/[^/?]+$/.test(path)) return Promise.resolve(detailBody.current);
    if (/\/items(\/|$)/.test(path) && init?.method) return Promise.resolve({ ok: true, item: { id: "new-1" } });
    return new Promise(() => undefined);
  }),
}));
vi.mock("./MobileSkuPicker", () => ({
  MobileSkuPicker: ({ onPick }: { onPick: (s: unknown) => void }) => (
    <button type="button" data-testid="sku-picker"
      onClick={() => onPick({ itemCode: "DINING CHAIR", itemGroup: "dining", name: "Dining Chair", unitPriceSen: 5000, category: "DINING", defaultVariants: {} })}>
      pick
    </button>
  ),
}));
vi.mock("../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => vi.fn() }));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => vi.fn(), usePrompt: () => vi.fn() }));
vi.mock("../vendor/scm/components/PromptDialog", () => ({ usePrompt: () => vi.fn() }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: { id: 1, name: "Sales" }, can: () => true }) }));
vi.mock("../vendor/scm/lib/auth", async (orig) => ({
  ...(await orig<typeof import("../vendor/scm/lib/auth")>()),
  useAuth: () => ({ staff: null, user: null }),
}));

import { MobileNewSO } from "./MobileNewSO";
import { authedFetch } from "../vendor/scm/lib/authed-fetch";

afterEach(() => { cleanup(); vi.mocked(authedFetch).mockClear(); });

const DOC = "2990-SO-2612-130";
const header = {
  doc_no: DOC, status: "CONFIRMED", so_date: "2026-12-26", debtor_name: "Ada", phone: "+60123456789",
  email: "a@b.c", address1: "1 Jalan", customer_state: "Selangor", city: "Shah Alam", postcode: "40000",
  processing_date: null, customer_delivery_date: null, version: 3, currency: "MYR",
  has_children: false, downstream_fully_frozen: false,
};
const line = (remark: string | null, variants: Record<string, unknown>) => ({
  id: "line-1", doc_no: DOC, item_group: "dining", item_code: "DINING TABLE TOP", description: "DINING TABLE TOP", qty: 1,
  unit_price_sen: 374000, discount_sen: 0, variants, remark, cancelled: false,
  line_delivery_date: null, line_delivery_date_overridden: false, downstream_frozen: false,
});

const mount = async (item: unknown) => {
  detailBody.current = { salesOrder: header, items: [item] };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MobileNewSO mode="edit" docNo={DOC} openAddLine={false} onBack={() => undefined} onSaved={() => undefined} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(remarks()).toHaveLength(1));
};
const remarks = () => screen.queryAllByPlaceholderText("e.g. LHF chaise facing window") as HTMLInputElement[];
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
const lineWrite = async (method: string) => {
  const find = () => vi.mocked(authedFetch).mock.calls.find(([p, init]) => /\/items(\/|$)/.test(p) && (init as { method?: string } | undefined)?.method === method);
  await waitFor(() => expect(find()).toBeTruthy());
  return JSON.parse(String((find()![1] as { body: string }).body)) as Record<string, unknown>;
};

describe("phone SO editor: the line remark reaches the field the PDF prints", () => {
  it("an edited remark is sent as the line remark", async () => {
    await mount(line(null, {}));
    fireEvent.change(remarks()[0]!, { target: { value: " MDL-001WN " } });
    save();
    expect((await lineWrite("PATCH")).remark).toBe("MDL-001WN");
  });

  it("a remark that replaces an older one is sent, so the old one stops printing", async () => {
    await mount(line("MT-505OV", { remark: "MT-505OV" }));
    fireEvent.change(remarks()[0]!, { target: { value: "MT-505OV5.3ft" } });
    save();
    expect((await lineWrite("PATCH")).remark).toBe("MT-505OV5.3ft");
  });

  it("clearing a remark typed on the desktop is saved", async () => {
    await mount(line("MT-505OV", {}));
    fireEvent.change(remarks()[0]!, { target: { value: "" } });
    save();
    expect((await lineWrite("PATCH")).remark).toBe("");
  });

  it("a line added to a saved order carries its remark", async () => {
    await mount(line(null, {}));
    fireEvent.click(screen.getByRole("button", { name: /add line/i }));
    fireEvent.click(screen.getByText(/Pick a product/));
    fireEvent.click(screen.getByTestId("sku-picker"));
    fireEvent.change(remarks()[1]!, { target: { value: "7011DC-LS" } });
    save();
    expect((await lineWrite("POST")).remark).toBe("7011DC-LS");
  });
});
