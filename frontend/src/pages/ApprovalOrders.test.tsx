import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock("../api/client", () => ({ api }));
vi.mock("./aiApprovalPdf", () => ({ approvalPdf: vi.fn(async () => "pdf") }));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { MobileAiApprovals } from "../mobile/MobileAiApprovals";
import { orderSheetRows } from "./aiApprovalExcel";
import { AiApprovals, type ApprovalItem } from "./AiConnectorApprovals";
import { ApprovalOrders, ordersLine, type SittingOrder } from "./ApprovalOrders";
import { rowsSoFar } from "./useAiApprovalRun";

const no = (i: number): string => `ZZTEST-SO-${String(i).padStart(4, "0")}`;
const order = (i: number, over: Partial<SittingOrder> = {}): SittingOrder => ({ order: no(i), customer: `ZZTEST Customer ${i}`, date: { before: "2026-12-28", after: "2027-01-09" }, status: { before: "Done Scheduling", after: "To Send Delivery Date" }, state: "waiting", text: "", ...over });
const many = Array.from({ length: 85 }, (_, i) => order(i + 1));
const card = (orders: SittingOrder[], state: ApprovalItem["state"]): ApprovalItem => ({
  id: "mcpx_1", state, title: "Move ZZTEST orders: 85 orders.", module: "delivery", tier: "high", company: "HOUZS",
  pairs: orders.flatMap((o, i) => [{ field: `Row ${i * 2 + 1} ${o.order}: scheduleDate`, before: "x", after: "y" }]),
  lines: [], createdAt: "2026-12-25T01:00:00Z", expiresAt: new Date(Date.now() + 90 * 60_000).toISOString(), decidedAt: "", result: "",
  bulk: { total: 170, done: 0, failed: 0, uncertain: 0, left: 170, rows: [{ row: 5, ok: false, text: "Not done: raw" }] }, orders,
});
const wrap = (n: ReactNode) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{n}</QueryClientProvider>;
const serve = (it: ApprovalItem): void => void api.get.mockImplementation(async (p: string) => (p.endsWith("/delegated") ? { items: [] } : { items: [it], counts: { waiting: 1, done: 0, rejected: 0, expired: 0 } }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("a scheduler's sitting on the approval page (owner 2026-12-25)", () => {
  it.each([["desktop", <AiApprovals key="d" focus />, "Not known, check in the ERP"], ["phone", <MobileAiApprovals key="m" onBack={() => {}} />, "Not known, check in ERP"]])("%s: a sitting nobody can say went through is not called refused", async (_name, page, badge) => {
    serve({ ...card([order(1, { state: "check", text: "Delivery date: not known, zz" })], "check"), result: "HTTP 500" });
    render(wrap(page));
    expect(await screen.findByText(badge)).toBeTruthy();
    expect(screen.queryByText(/refused/)).toBeNull();
    expect(screen.queryByText(/Try again later/)).toBeNull();
    expect(screen.getByText(/Check the record before sending it again/)).toBeTruthy();
  });

  it.each([["desktop", <AiApprovals key="d" focus />], ["phone", <MobileAiApprovals key="m" onBack={() => {}} />]])("%s: all 85 orders are listed with before and after, none behind a Show all", async (_name, page) => {
    serve(card(many, "waiting"));
    const { container } = render(wrap(page));
    await screen.findByText(no(1));
    for (let i = 1; i <= 85; i++) expect(screen.getByText(no(i))).toBeTruthy();
    expect(container.textContent).toContain("Delivery date: 2026/12/28 \u2192 2027/01/09");
    expect(container.textContent).toContain("Message status: Done Scheduling \u2192 To Send Delivery Date");
    expect(screen.queryByText(/Show all/)).toBeNull();
    expect(screen.queryByText(/Schedule date/)).toBeNull();
    expect(screen.getByText("85 orders")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download Excel" })).toBeTruthy();
  });

  it("once it ran, the orders to look at come first with their reason, and can be shown alone", () => {
    const ran = many.map((o, i) => (i === 40 ? { ...o, state: "failed" as const, text: "Delivery date: not changed. The record changed." } : i === 60 ? { ...o, state: "part" as const, text: "Delivery date: changed. Message status: not changed. Refused." } : { ...o, state: "done" as const, text: "Delivery date: changed. Message status: changed." }));
    expect(ordersLine(ran)).toBe("83 of 85 orders changed in full, 2 to look at");
    render(<ApprovalOrders orders={ran} />);
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(85);
    expect(rows[0].textContent).toContain(`41. ${no(41)}`);
    expect(rows[0].textContent).toContain("Not changed");
    expect(rows[1].textContent).toContain("Message status: not changed. Refused.");
    fireEvent.click(screen.getByLabelText("Show only the 2 not done"));
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("an order with no date of its own shows the customer's date as where it stands", () => {
    const { container } = render(<ApprovalOrders orders={[order(1, { date: { before: "", after: "2027-01-09" }, customerDate: "2026-12-27", status: undefined })]} />);
    expect(container.textContent).toContain("Delivery date: 2026/12/27 (the customer's date) \u2192 2027/01/09");
    expect(container.textContent).not.toContain("Message status");
  });

  it("Excel has one line per order, with the result once it ran", () => {
    expect(orderSheetRows(many)).toHaveLength(86);
    expect(orderSheetRows([order(1, { date: { before: "", after: "2027-01-09" }, customerDate: "2026-12-27" })])[1][3]).toBe("2026/12/27 (the customer's date)");
    expect(orderSheetRows([order(1, { state: "failed", text: "Delivery date: not changed. X" })])[1]).toEqual([1, no(1), "ZZTEST Customer 1", "2026/12/28", "2027/01/09", "Done Scheduling", "To Send Delivery Date", "Not changed", "Delivery date: not changed. X"]);
  });

  it("the progress bar reads the sitting's own count", () => {
    expect(rowsSoFar("40 of 170 changes have run so far.")).toEqual({ done: 40, total: 170 });
  });
});
