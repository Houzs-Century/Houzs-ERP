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

  function portal(pdf: () => Response) {
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      urls.push(String(url));
      return String(url).endsWith("/pdf") ? pdf() : new Response(JSON.stringify({ rows: [job()] }), { status: 200 });
    });
    return urls;
  }

  it("downloads the Delivery Order from its row without opening the row", async () => {
    const urls = portal(() => new Response("%PDF-", { status: 200, headers: { "Content-Type": "application/pdf" } }));
    const saved: string[] = [];
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:do", revokeObjectURL: () => undefined }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push(`${this.download} ${this.href}`); });
    render(<DeliveriesPage onExpired={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Download DO-1" }));
    await waitFor(() => expect(saved).toEqual(["DO-1.pdf blob:do"]));
    expect(urls.at(-1)).toContain("/api/threepl/deliveries/do-1/pdf");
    expect(screen.queryByText("Proof of delivery")).toBeNull();
  });

  it("says why a Delivery Order could not be downloaded, and lets them try again", async () => {
    let tries = 0;
    portal(() => (++tries === 1 ? new Response(JSON.stringify({ error: "Delivery not found." }), { status: 404 }) : new Response("%PDF-", { status: 200 })));
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:do", revokeObjectURL: () => undefined }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    render(<DeliveriesPage onExpired={() => undefined} />);
    const button = await screen.findByRole("button", { name: "Download DO-1" });
    fireEvent.click(button);
    expect(await screen.findByText("DO-1: Delivery not found.")).toBeTruthy();
    expect(button).toHaveProperty("disabled", false);
    fireEvent.click(button);
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(screen.queryByText("DO-1: Delivery not found.")).toBeNull();
  });

  it("offers the same download inside the opened row, where a phone shows it", async () => {
    portal(() => new Response("%PDF-", { status: 200 }));
    render(<DeliveriesPage onExpired={() => undefined} />);
    fireEvent.click(await screen.findByText("Tan"));
    expect(screen.getAllByRole("button", { name: "Download DO-1" })).toHaveLength(2);
  });

  it("goes back to sign-in when the session ended", async () => {
    portal(() => new Response(JSON.stringify({ error: "Please sign in again." }), { status: 401 }));
    const onExpired = vi.fn();
    render(<DeliveriesPage onExpired={onExpired} />);
    fireEvent.click(await screen.findByRole("button", { name: "Download DO-1" }));
    await waitFor(() => expect(onExpired).toHaveBeenCalledOnce());
  });
});
