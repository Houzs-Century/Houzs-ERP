/* Convert on the phone (docs/bugs/0933): the New SO screen opened from a
 * cancelled order's money panel carries that order's customer and lines and
 * one "Convert from cancelled SO" row per pick, the pick already made and the
 * amount already there; creating it posts that row as the server records it.
 * Same harness as MobileNewSO.frozenLines.test.tsx — the screen is MOUNTED
 * under a real QueryClient with authedFetch faked: the reads and writes these
 * two tests need answer, every other request stays pending.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const { detailBody, uploadSlipFull } = vi.hoisted(() => ({ detailBody: { current: null as unknown }, uploadSlipFull: vi.fn() }));

vi.mock("../vendor/scm/lib/slip", async (orig) => ({ ...(await orig<Record<string, unknown>>()), uploadSlipFull }));
vi.mock("../vendor/scm/lib/authed-fetch", async (orig) => ({
  ...(await orig<typeof import("../vendor/scm/lib/authed-fetch")>()),
  authedFetch: vi.fn((path: string, init?: { method?: string }) => {
    if (path === "/mfg-sales-orders/validate") return Promise.resolve({ problems: [] });
    if (path === "/mfg-sales-orders" && init?.method === "POST") return Promise.resolve({ docNo: FRESH });
    if (path === `/mfg-sales-orders/${FRESH}/payments` && init?.method === "POST") return Promise.resolve({ payment: {} });
    if (path.startsWith("/staff/pickable")) return Promise.resolve({ staff: [{ id: PHONE.collectedBy, name: "Aina", active: true }] });
    if (/\/mfg-sales-orders\/with-money/.test(path)) {
      return Promise.resolve({ orders: [{ docNo: OLD, customer: "Ada", status: "CANCELLED", cancelledOn: "2026-08-01", remainingSen: 336_500, bookedSen: 336_500, movableSen: 336_500, keepSen: 0 }], totalRemainingSen: 336_500 });
    }
    if (/\/mfg-sales-orders\/[^/?]+$/.test(path)) return Promise.resolve(detailBody.current);
    return new Promise(() => undefined);
  }),
}));
vi.mock("../vendor/scm/components/NotifyDialog", () => ({ useNotify: () => vi.fn() }));
vi.mock("../vendor/scm/components/ConfirmDialog", () => ({ useConfirm: () => vi.fn(), usePrompt: () => vi.fn() }));
vi.mock("../vendor/scm/components/PromptDialog", () => ({ usePrompt: () => vi.fn() }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: { id: 1, name: "Owner" }, can: () => true }) }));
vi.mock("../vendor/scm/lib/auth", async (orig) => ({
  ...(await orig<typeof import("../vendor/scm/lib/auth")>()),
  useAuth: () => ({ staff: null, user: null }),
}));

import { MobileNewSO } from "./MobileNewSO";
import { authedFetch } from "../vendor/scm/lib/authed-fetch";
import { CONVERT_LABEL } from "../vendor/scm/lib/so-money-queries";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const OLD = "2990-SO-2607-024";
const FRESH = "2990-SO-2609-050";
const PHONE = JSON.parse(readFileSync(resolve(process.cwd(), "../backend/tests/fixtures/phone-converted-payment.json"), "utf8")).body as {
  paidAt: string; amountSen: number; accountSheet: string; approvalCode: string; collectedBy: string; uploadSessionId: string; convertedFromDocNo: string;
};

const cancelledOrder = {
  doc_no: OLD, status: "CANCELLED", so_date: "2026-07-01", debtor_name: "Ada", phone: "+60123456789",
  email: "a@b.c", address1: "1 Jalan", customer_state: "Selangor", city: "Shah Alam", postcode: "40000",
  processing_date: null, customer_delivery_date: "2026-08-20", version: 2, currency: "MYR",
  has_children: false, downstream_fully_frozen: false,
};
const item = {
  id: "line-1", doc_no: OLD, item_group: "mattress", item_code: "MT-QUEEN", description: "MT-QUEEN name", qty: 1,
  unit_price_sen: 336_500, discount_sen: 0, variants: {}, remark: null, cancelled: false,
  line_delivery_date: "2026-08-20", line_delivery_date_overridden: false, downstream_frozen: false,
  photo_urls: ["so/old/photo-1.jpg"],
};

describe("phone New SO opened by Convert", () => {
  it("copies the cancelled order's customer and lines (fresh, without its photos) and seeds one converted row per pick", async () => {
    detailBody.current = { salesOrder: cancelledOrder, items: [item] };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MobileNewSO mode="new" openAddLine={false} onBack={() => undefined}
          convertFrom={{ copyFrom: OLD, picks: [{ docNo: OLD, amountSen: 336_500 }] }} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByDisplayValue("Ada")).toBeTruthy());
    expect(container.textContent).toContain("MT-QUEEN");
    const source = screen.getByLabelText("Cancelled order") as HTMLSelectElement;
    expect(source.value).toBe(OLD);
    const methods = Array.from(container.querySelectorAll("select")).filter((s) => Array.from(s.options).some((o) => o.value === CONVERT_LABEL));
    expect(methods.length).toBeGreaterThan(0);
    expect(methods[0]!.value).toBe(CONVERT_LABEL);
    expect(screen.getByDisplayValue("3365.00")).toBeTruthy();
  });

  it("records the row on the created order with everything typed beside the pick", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${PHONE.paidAt}T04:00:00Z`) });
    detailBody.current = { salesOrder: cancelledOrder, items: [item] };
    uploadSlipFull.mockResolvedValue({ uploadSessionId: PHONE.uploadSessionId });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MobileNewSO mode="new" openAddLine={false} onBack={() => undefined}
          convertFrom={{ copyFrom: OLD, picks: [{ docNo: PHONE.convertedFromDocNo, amountSen: PHONE.amountSen }] }} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByDisplayValue("Ada")).toBeTruthy());
    const collector = screen.getByText("Collected By").parentElement!.querySelector("select")!;
    await waitFor(() => expect(Array.from(collector.options).map((o) => o.value)).toContain(PHONE.collectedBy));
    fireEvent.change(collector, { target: { value: PHONE.collectedBy } });
    fireEvent.change(screen.getByPlaceholderText("Sheet ref"), { target: { value: PHONE.accountSheet } });
    fireEvent.change(screen.getByPlaceholderText("Terminal no"), { target: { value: PHONE.approvalCode } });
    fireEvent.change(screen.getByText("Slip").parentElement!.querySelector("input[type=file]")!, { target: { files: [new File(["x"], "slip.jpg", { type: "image/jpeg" })] } });
    await waitFor(() => expect(screen.getByText(/Slip attached/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Create Sales Order" }));
    const posted = () => vi.mocked(authedFetch).mock.calls.filter(([p, init]) => p === `/mfg-sales-orders/${FRESH}/payments` && init?.method === "POST");
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(JSON.parse(String(posted()[0]![1]!.body))).toEqual(PHONE);
  });
});
