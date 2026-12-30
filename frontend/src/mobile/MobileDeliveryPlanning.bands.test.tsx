import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { todayMyt } from "../vendor/scm/lib/dates";

type Answer = { ok: (rows: Record<string, unknown>[]) => void; fail: () => void };
const h = vi.hoisted(() => ({ asked: [] as string[], waiting: new Map<string, unknown>() }));
const waiting = h.waiting as Map<string, Answer>;

vi.mock("../vendor/scm/lib/authed-fetch", () => ({
  authedFetch: vi.fn((url: string) => {
    const band = /\/delivery-planning\?band=(\d)&page=0/.exec(url)?.[1];
    if (url.includes("/delivery-planning")) h.asked.push(url);
    if (!band) return Promise.resolve([]);
    return new Promise((resolve, reject) => {
      h.waiting.set(band, {
        ok: (orders: unknown[]) => resolve({ orders, counts: {}, regions: [], band: { band: Number(band), page: 0, page_count: 1 } }),
        fail: () => reject(new Error("down")),
      });
    });
  }),
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, name: "Test", position_capabilities: [] }, can: () => true, pageAccess: { areas: {}, level: null } }),
}));

import { MobileDeliveryPlanning } from "./MobileDeliveryPlanning";
import { ConfirmProvider } from "../vendor/scm/components/ConfirmDialog";
import { ToastProvider } from "../hooks/useToast";

const stop = (n: string, over: Record<string, unknown> = {}) => ({
  so_doc_no: n, row_type: "dp", ref: n, delivery_state: "PENDING_DELIVERY", debtor_name: `Cust ${n}`,
  effective_delivery_date: todayMyt(), time_range: null,
  crew: { driver: "Khalid", helper: null, lorry: null }, delivery_orders: [], ...over,
});
const answer = async (band: string, rows: Record<string, unknown>[] | "fail") => {
  await vi.waitFor(() => expect(waiting.has(band)).toBe(true));
  const w = waiting.get(band)!;
  waiting.delete(band);
  await act(async () => { if (rows === "fail") w.fail(); else w.ok(rows); });
};
const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ToastProvider><MemoryRouter><ConfirmProvider>
      <MobileDeliveryPlanning showSoNote={false} onBack={() => {}} completedDoNumber={null} onPostage={null} />
    </ConfirmProvider></MemoryRouter></ToastProvider>
  </QueryClientProvider>,
);

beforeEach(() => { h.asked.length = 0; waiting.clear(); });
afterEach(async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { for (const [k, w] of [...waiting]) { waiting.delete(k); w.ok([]); } });
  cleanup();
});

describe("the phone run-sheet shows the nearest dates first", () => {
  it("draws today's stops while the other dates are still loading, and never asks for the whole board", async () => {
    mount();
    expect(screen.getByText("Loading…")).toBeTruthy();
    await answer("1", [stop("A1")]);
    expect(await screen.findByText(/Cust A1/)).toBeTruthy();
    expect(screen.getByText("Loading more deliveries…")).toBeTruthy();
    for (const b of ["2", "3", "4", "5"]) await answer(b, []);
    await waitFor(() => expect(screen.queryByText("Loading more deliveries…")).toBeNull());
    expect(h.asked.some((u) => u.includes("region=ALL"))).toBe(false);
  });

  it("says there are no stops only once every date is in, and adds a trip today for an order dated far away", async () => {
    mount();
    await answer("1", []);
    expect(screen.queryByText("No stops on today's run.")).toBeNull();
    await answer("2", []);
    await answer("3", [stop("C1", { effective_delivery_date: "2020-01-01", trip_date: todayMyt() })]);
    expect(await screen.findByText(/Cust C1/)).toBeTruthy();
    for (const b of ["4", "5"]) await answer(b, []);
  });

  it("with nothing on any date it says so", async () => {
    mount();
    for (const b of ["1", "2", "3", "4", "5"]) await answer(b, []);
    expect(await screen.findByText("No stops on today's run.")).toBeTruthy();
  });

  it("a date group that fails keeps the stops already shown and offers Retry", async () => {
    mount();
    await answer("1", [stop("A1")]);
    await answer("2", "fail");
    expect(await screen.findByText("Some deliveries did not load.")).toBeTruthy();
    expect(screen.getByText(/Cust A1/)).toBeTruthy();
    for (const b of ["3", "4", "5"]) await answer(b, []);
    fireEvent.click(screen.getByText("Retry"));
    await answer("2", []);
    await waitFor(() => expect(screen.queryByText("Some deliveries did not load.")).toBeNull());
  });
});
