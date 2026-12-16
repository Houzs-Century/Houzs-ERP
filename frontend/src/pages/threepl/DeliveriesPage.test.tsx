import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { formatDate } from "../../lib/utils";
import { DeliveriesPage, fmtDay, goodsOf, inTab, incomingOf, lastMileBadge, money, stockBadge } from "./DeliveriesPage";
import type { DeliveryItem, DeliveryJob } from "./api";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const item = (over: Partial<DeliveryItem> = {}): DeliveryItem => ({
  code: "M1", description: "Mattress", description2: null, qty: 1, uom: "PCS", category: "Mattress", variant: "Queen",
  stock: "READY", poEta: null, incoming: [], ...over,
});

const job = (over: Partial<DeliveryJob> = {}): DeliveryJob => ({
  key: "do-1", soDocNo: "SO-1", doNo: "DO-1", customer: "Tan", address: "1 Jalan A", phone: "0123",
  customerDate: "2026-12-20", plannedDate: null, exemptionDate: "2026-12-20", balanceSen: 150000, status: "CONFIRMED",
  dpState: "PENDING_SCHEDULE", doDate: "2026-12-16", lorry: "VAA 1", driver: "Ali", helpers: [], departedAt: null,
  arrivedAt: null, deliveredAt: null, proof: false, done: false, items: [item()], ...over,
});

describe("3PL deliveries page", () => {
  it("formats days, money and the goods", () => {
    expect(fmtDay("2026-12-05")).toBe(formatDate("2026-12-05"));
    expect(fmtDay(null)).toBe("");
    expect(money(150000)).toBe("RM 1,500.00");
    expect(goodsOf(job())).toBe("1 x Mattress (Queen)");
  });

  it("tells whether the goods are in and when the rest is due", () => {
    expect(stockBadge(job()).label).toBe("Ready to deliver");
    const waiting = job({ items: [item({ stock: "PENDING", poEta: "2026-12-22", incoming: [{ po: "PO-1", eta: "2026-12-22" }] })] });
    expect(stockBadge(waiting).label).toBe(`Goods due ${formatDate("2026-12-22")}`);
    expect(incomingOf(waiting)).toBe(`PO-1 ETA ${formatDate("2026-12-22")}`);
    expect(stockBadge(job({ items: [item({ stock: "PENDING" })] })).label).toBe("Not in stock yet");
  });

  it("follows Delivery Planning's tabs and Last Mile's steps", () => {
    expect(inTab(job(), "open")).toBe(true);
    expect(inTab(job({ dpState: "OVERDUE" }), "overdue")).toBe(true);
    expect(inTab(job({ done: true }), "open")).toBe(false);
    expect(lastMileBadge(job({ departedAt: "2026-12-16 09:00" })).label).toBe("On the way");
    expect(lastMileBadge(job({ done: true })).label).toBe("Delivered");
  });

  it("lists the jobs and saves a new date from the column", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      const payload = String(url).endsWith("/deliveries") ? { rows: [job()] } : { ok: true, plannedDate: "2026-12-30" };
      return new Response(JSON.stringify(payload), { status: 200 });
    });
    render(<DeliveriesPage onExpired={() => undefined} />);
    expect(await screen.findByText("DO-1")).toBeTruthy();
    const box = screen.getByLabelText("Delivery date for DO-1");
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "20261230" } });
    await waitFor(() => expect(screen.getByText(`DO-1: delivery date set to ${formatDate("2026-12-30")}`)).toBeTruthy());
    expect(calls.at(-1)).toEqual({ url: expect.stringContaining("/api/threepl/deliveries/date"), body: { key: "do-1", date: "2026-12-30" } });
  });
});
