import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { uploadSlipFull } = vi.hoisted(() => ({ uploadSlipFull: vi.fn() }));

vi.mock("../vendor/scm/lib/slip", async (orig) => ({ ...(await orig<Record<string, unknown>>()), uploadSlipFull }));
vi.mock("../vendor/scm/lib/authed-fetch", async (orig) => ({
  ...(await orig<typeof import("../vendor/scm/lib/authed-fetch")>()),
  authedFetch: vi.fn((path: string, init?: { method?: string }) => {
    if (path === "/so-dropdown-options") return Promise.resolve({ options: OPTIONS });
    if (path.startsWith(`/mfg-sales-orders/${DOC}/payments`) && init?.method) return Promise.resolve({ payment: {} });
    if (path === "/mfg-sales-orders/validate") return Promise.resolve({ problems: [] });
    if (path === "/mfg-sales-orders" && init?.method === "POST") return Promise.resolve({ docNo: DOC });
    if (path.startsWith("/staff/pickable")) return Promise.resolve({ staff: [{ id: "st-1", name: "Aina", active: true }] });
    if (/\/mfg-sales-orders\/with-money/.test(path)) return Promise.resolve({ orders: [], totalRemainingSen: 0 });
    if (/\/mfg-sales-orders\/[^/?]+$/.test(path)) return Promise.resolve({ salesOrder: OLD_ORDER, items: [OLD_LINE] });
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

import { AddPaymentSheet, type RecordedPayment } from "./RecordedPayments";
import { MobileNewSO } from "./MobileNewSO";
import { authedFetch } from "../vendor/scm/lib/authed-fetch";
import { CONVERT_LABEL } from "../vendor/scm/lib/so-money-queries";

const DOC = "DEMO-SO-902";
const OLD = "DEMO-SO-901";
const TODAY = "2026-09-20";

const list = (category: string, values: string[]) =>
  values.map((value, i) => ({ id: `${category}-${value}`, category, value, label: value, sortOrder: i + 1, active: true }));
const OPTIONS = {
  payment_method: list("payment_method", ["Merchant", "Online", "Installment", "Cash"]),
  payment_merchant: list("payment_merchant", ["GHL", "MBB", "PBB"]),
  installment_plan: list("installment_plan", ["One-off", "6 months", "12 months"]),
  online_type: list("online_type", ["Bank Transfer", "TNG"]),
  customer_type: [], building_type: [], relationship: [], venue: [],
};

const OLD_ORDER = {
  doc_no: OLD, status: "CANCELLED", so_date: "2026-07-01", debtor_name: "Ada", phone: "+60123456789",
  email: "a@b.c", address1: "1 Jalan", customer_state: "Selangor", city: "Shah Alam", postcode: "40000",
  processing_date: null, customer_delivery_date: "2026-10-20", version: 2, currency: "MYR",
  has_children: false, downstream_fully_frozen: false,
};
const OLD_LINE = {
  id: "line-1", doc_no: OLD, item_group: "mattress", item_code: "MT-QUEEN", description: "MT-QUEEN name", qty: 1,
  unit_price_sen: 336_500, discount_sen: 0, variants: {}, remark: null, cancelled: false,
  line_delivery_date: "2026-10-20", line_delivery_date_overridden: false, downstream_frozen: false, photo_urls: [],
};

const stored = (over: Partial<RecordedPayment>): RecordedPayment => ({
  id: "pay-1", version: 3, amount_sen: 60_000, method: "installment", merchant_provider: "PBB", installment_months: 12,
  paid_at: TODAY, account_sheet: "PBB", approval_code: "T-1", collected_by: "st-1", created_at: `${TODAY}T02:00:00Z`, ...over,
});

const onScreen = (ui: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const picker = (label: string | RegExp) => screen.getByText(label).parentElement!.querySelector("select") as HTMLSelectElement;
const pick = async (label: string | RegExp, value: string) => {
  await waitFor(() => expect(Array.from(picker(label).options).map((o) => o.value)).toContain(value));
  fireEvent.change(picker(label), { target: { value } });
};
const attachSlip = async (container: HTMLElement) => {
  const inputs = container.querySelectorAll("input[type=file]");
  fireEvent.change(inputs[inputs.length - 1]!, { target: { files: [new File(["x"], "slip.jpg", { type: "image/jpeg" })] } });
  await waitFor(() => expect(screen.getByText(/Slip attached/)).toBeTruthy());
};
const sent = (method: "POST" | "PATCH") =>
  vi.mocked(authedFetch).mock.calls
    .filter(([path, init]) => path.startsWith(`/mfg-sales-orders/${DOC}/payments`) && init?.method === method)
    .map(([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY}T04:00:00Z`) });
  vi.mocked(authedFetch).mockClear();
  uploadSlipFull.mockResolvedValue({ uploadSessionId: "slip-session-1" });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("an Installment payment on the phone", () => {
  it("added to an order is sent as Installment, with the bank and the months picked", async () => {
    const { container } = onScreen(<AddPaymentSheet docNo={DOC} staff={[{ id: "st-1", name: "Aina" }]} onClose={() => {}} onSaved={() => {}} />);
    await pick("Method", "Installment");
    await pick("Bank", "PBB");
    await pick("Plan", "6 months");
    fireEvent.change(screen.getByText("Amount").parentElement!.querySelector("input")!, { target: { value: "600.00" } });
    await attachSlip(container);
    fireEvent.click(screen.getByRole("button", { name: "Record Payment" }));
    await waitFor(() => expect(sent("POST")).toHaveLength(1));
    expect(sent("POST")[0]).toMatchObject({ method: "installment", merchantProvider: "PBB", installmentMonths: 6, amountSen: 60_000, uploadSessionId: "slip-session-1" });
  });

  it("opened for edit keeps its method, bank and months when only the amount is changed", async () => {
    onScreen(<AddPaymentSheet docNo={DOC} staff={[]} editPayment={stored({})} onClose={() => {}} onSaved={() => {}} />);
    expect(picker("Method").value).toBe("Installment");
    fireEvent.change(screen.getByText("Amount").parentElement!.querySelector("input")!, { target: { value: "650.00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent("PATCH")).toHaveLength(1));
    expect(sent("PATCH")[0]).toMatchObject({ method: "installment", merchantProvider: "PBB", installmentMonths: 12, amountSen: 65_000, version: 3 });
  });

  it("typed on a new order is sent as Installment, with the bank and the months picked", async () => {
    const { container } = onScreen(
      <MobileNewSO mode="new" openAddLine={false} onBack={() => undefined} convertFrom={{ copyFrom: OLD, picks: [{ docNo: OLD, amountSen: 336_500 }] }} />,
    );
    await waitFor(() => expect(screen.getByDisplayValue("Ada")).toBeTruthy());
    expect(picker("Method").value).toBe(CONVERT_LABEL);
    await pick("Method", "Installment");
    await pick("Bank", "PBB");
    await pick("Plan", "6 months");
    await attachSlip(container);
    fireEvent.click(screen.getByRole("button", { name: "Create Sales Order" }));
    await waitFor(() => expect(sent("POST")).toHaveLength(1));
    expect(sent("POST")[0]).toMatchObject({ method: "installment", merchantProvider: "PBB", installmentMonths: 6, amountSen: 336_500, uploadSessionId: "slip-session-1" });
  });
});

describe("a payment stored under a method the list does not have", () => {
  it("opens as itself, is refused by name, and saves once a method is picked", async () => {
    onScreen(<AddPaymentSheet docNo={DOC} staff={[]} editPayment={stored({ method: "imported", merchant_provider: null, installment_months: null })} onClose={() => {}} onSaved={() => {}} />);
    expect(picker("Method").value).toBe("imported");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.getByText(/Payment method "imported" is not one of/)).toBeTruthy());
    expect(sent("PATCH")).toHaveLength(0);
    await pick("Method", "Cash");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(sent("PATCH")).toHaveLength(1));
    expect(sent("PATCH")[0]).toMatchObject({ method: "cash" });
  });
});
