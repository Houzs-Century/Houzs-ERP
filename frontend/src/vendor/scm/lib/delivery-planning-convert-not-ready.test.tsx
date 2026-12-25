import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { useConvertSosToDo, type ConvertNeedsAddress } from "./delivery-planning-queries";
import { convertSummary, type ConvertPickLine, type NotReadyChoice } from "./convert-not-ready";
import { NotReadyChoiceDialog } from "../components/NotReadyChoiceDialog";
import { AddressCheckListDialog } from "../components/AddressCheckListDialog";

vi.mock("./dialog-service", () => ({ serviceNotify: vi.fn() }));
vi.mock("./sales-order-queries", () => ({ invalidateSoLists: vi.fn() }));

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock("./authed-fetch", () => ({ authedFetch }));

const pending = { status: "PENDING" as const, reason: "No stock has been set aside for this line yet." };
const LINES: ConvertPickLine[] = [
  { soItemId: "a1", docNo: "SO-A", remaining: 1, itemCode: "BED-1", notReady: null },
  { soItemId: "a2", docNo: "SO-A", remaining: 2, itemCode: "BOLSTER", notReady: pending },
  { soItemId: "b1", docNo: "SO-B", remaining: 1, itemCode: "PILLOW", notReady: pending },
  { soItemId: "c1", docNo: "SO-C", remaining: 1, itemCode: "SOFA", notReady: null },
];

const posts: Array<{ picks: Array<{ soItemId: string }>; confirmNotReady?: boolean }> = [];
beforeEach(() => {
  posts.length = 0;
  authedFetch.mockReset();
  authedFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/delivery-orders-mfg/deliverable-so-lines")) return { lines: LINES };
    if (url.startsWith("/delivery-orders-mfg/from-sos")) {
      posts.push(JSON.parse(String(init?.body)));
      return { id: `do-${posts.length}`, doNumber: `DO-${posts.length}` };
    }
    return {};
  });
});

const wrapper = ({ children }: { children: React.ReactNode }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
};

async function run(answer: NotReadyChoice | null) {
  const ask = vi.fn(async () => answer);
  const { result } = renderHook(() => useConvertSosToDo(), { wrapper });
  const res = await result.current.mutateAsync({ docNos: ["SO-A", "SO-B", "SO-C"], chooseNotReady: ask });
  return { res, ask };
}

describe("Delivery Planning convert asks Item Not Ready once for the whole batch", () => {
  test("asks one time, naming every not-ready line across the orders", async () => {
    const { ask } = await run("ready_only");
    expect(ask).toHaveBeenCalledTimes(1);
    expect((ask.mock.calls[0] as unknown as [ConvertPickLine[]])[0].map((l) => l.soItemId)).toEqual(["a2", "b1"]);
  });

  test("Ready items only: leaves not-ready lines on the order, and an order with none ready gets no DO", async () => {
    const { res } = await run("ready_only");
    expect(posts.map((p) => p.picks.map((x) => x.soItemId)).sort()).toEqual([["a1"], ["c1"]]);
    expect(posts.every((p) => p.confirmNotReady === undefined)).toBe(true);
    expect(res.skipped).toEqual([{ docNo: "SO-B", reason: "not_ready" }]);
    expect(res.leftNotReady.map((l) => l.soItemId)).toEqual(["a2", "b1"]);
  });

  test("Deliver all anyway: every line goes, answered once so the server does not ask per order", async () => {
    const { res } = await run("all");
    expect(posts).toHaveLength(3);
    expect(posts.every((p) => p.confirmNotReady === true)).toBe(true);
    expect(res.skipped).toEqual([]);
    expect(res.leftNotReady).toEqual([]);
  });

  test("Cancel creates nothing", async () => {
    const { res } = await run(null);
    expect(res.cancelled).toBe(true);
    expect(posts).toHaveLength(0);
  });

  test("the notice names what was left for later", () => {
    const s = convertSummary({
      converted: [{ docNo: "SO-A", doNumber: "DO-1" }],
      skipped: [{ docNo: "SO-B", reason: "not_ready" }],
      failed: [],
      leftNotReady: [LINES[1]!, LINES[2]!],
    });
    expect(s.body).toContain("No DO for 1 with no ready items: SO-B.");
    expect(s.body).toContain("Left on the Sales Order for later (not ready): BOLSTER (SO-A), PILLOW (SO-B).");
  });

  test("the dialog's three answers", () => {
    const onChoose = vi.fn();
    render(<NotReadyChoiceDialog lines={[LINES[1]!, LINES[2]!]} onChoose={onChoose} />);
    expect(screen.getAllByTestId("not-ready-line")).toHaveLength(2);
    fireEvent.click(screen.getByText("Ready items only"));
    fireEvent.click(screen.getByText("Deliver all anyway"));
    fireEvent.click(screen.getByText("Cancel"));
    expect(onChoose.mock.calls).toEqual([["ready_only"], ["all"], [null]]);
  });
});

describe("an order whose address needs a check stays out of the batch (owner 2026-12-24)", () => {
  const refuse = (docItem: string) => authedFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/delivery-orders-mfg/deliverable-so-lines")) return { lines: LINES };
    const body = JSON.parse(String(init?.body)) as { picks: Array<{ soItemId: string }>; confirmAddress?: boolean };
    if (body.picks[0]!.soItemId === docItem && body.confirmAddress !== true) {
      throw Object.assign(new Error("x"), { body: JSON.stringify({ error: "address_needs_check", docNo: "SO-C", address: "1 Jalan A, 43500 Semenyih", postcode: "40170", city: "Shah Alam", postcodes: ["43500"], oldCity: null }) });
    }
    return { id: "do", doNumber: `DO-${body.picks[0]!.soItemId}` };
  });

  test("the others get their DO, and it is listed instead of failing", async () => {
    refuse("c1");
    const { res } = await run("ready_only");
    expect(res.converted.map((c) => c.docNo)).toEqual(["SO-A"]);
    expect(res.failed).toEqual([]);
    expect(res.needsAddress.map((n) => n.docNo)).toEqual(["SO-C"]);
  });

  test("confirming one row creates that DO with the same lines", async () => {
    refuse("c1");
    const { res } = await run("ready_only");
    render(<AddressCheckListDialog created={1} rows={res.needsAddress as ConvertNeedsAddress[]} onClose={vi.fn()} />, { wrapper });
    expect(screen.getByText("1 Delivery Order created, 1 needs an address check")).toBeTruthy();
    fireEvent.click(screen.getByText("Address is correct, convert"));
    expect(await screen.findByText("DO-c1 created")).toBeTruthy();
    expect(screen.queryByText("Open SO")).toBeNull();
  });

  test("an address that changed since the list is shown again instead of converted", async () => {
    const shown = { docNo: "SO-C", address: "1 Jalan A, 43500 Semenyih", postcode: "40170", city: "Shah Alam", postcodes: ["43500"], oldCity: null, companyId: 1 };
    const row: ConvertNeedsAddress = { docNo: "SO-C", check: shown, picks: [{ soItemId: "c1", qty: 1 }], choice: null };
    const bodies: Array<Record<string, unknown>> = [];
    authedFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { confirmedAddress: { address: string } };
      bodies.push(body);
      if (body.confirmedAddress.address === shown.address) {
        throw Object.assign(new Error("x"), { body: JSON.stringify({ ...shown, error: "address_needs_check", address: "Taman Baru, 81300 Skudai", postcodes: ["81300"] }) });
      }
      return { id: "do", doNumber: "DO-c1" };
    });
    render(<AddressCheckListDialog created={0} rows={[row]} onClose={vi.fn()} />, { wrapper });
    fireEvent.click(screen.getByText("Address is correct, convert"));
    expect((await screen.findByRole("alert")).textContent).toContain("has changed");
    expect(screen.getByTestId("address-check-row").textContent).toContain("Taman Baru, 81300 Skudai");
    fireEvent.click(screen.getByText("Address is correct, convert"));
    expect(await screen.findByText("DO-c1 created")).toBeTruthy();
    expect(bodies.at(-1)).toMatchObject({ confirmAddress: true, confirmedAddress: { address: "Taman Baru, 81300 Skudai" } });
  });

  test("Open SO carries the order's company and keeps the sign-in", () => {
    const check = { docNo: "SO-C", address: "1 Jalan A", postcode: "40170", city: "Shah Alam", postcodes: [], oldCity: null, companyId: 2 };
    render(<AddressCheckListDialog created={0} rows={[{ docNo: "SO-C", check, picks: [], choice: null }]} onClose={vi.fn()} />, { wrapper });
    const link = screen.getByText("Open SO");
    expect(link.getAttribute("href")).toBe("/scm/sales-orders/SO-C?edit=1&company=2");
    expect(link.getAttribute("rel")).toBe("opener");
  });
});
