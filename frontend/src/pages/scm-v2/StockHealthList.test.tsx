/* Owner 2026-10-31: the dead / buffer table showed 40 of 717 rows, with no sort or export. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

const rows = Array.from({ length: 120 }, (_, i) => ({ warehouse: i % 2 ? "KL WAREHOUSE" : "PG WAREHOUSE", category: "MATTRESS", itemCode: `ITEM-${String(i).padStart(3, "0")}`, variantKey: "", name: null, qty: i + 1, valueSen: (i + 1) * 100, idleDays: i, noVariant: i === 5 }));
vi.mock("../../vendor/scm/lib/authed-fetch", () => ({ authedFetch: vi.fn(async () => ({ dead: rows, buffer: [] })) }));
const { StockHealthList, stockHealthSheet, sofaSets, mergeSofaSets } = await import("./StockHealthList");

const mount = (warehouse: string | null = null) => render(<QueryClientProvider client={new QueryClient()}><StockHealthList kind="dead" query="x=1" catLabel={(k) => k} category={null} warehouse={warehouse} /></QueryClientProvider>);

describe("StockHealthList", () => {
  it("lists every row and sorts by a clicked header", async () => {
    mount();
    await waitFor(() => expect(screen.getByText("120 rows · RM 7,260.00")).toBeTruthy());
    expect(document.querySelectorAll("tbody tr").length).toBe(120);
    fireEvent.click(screen.getByText(/Dead qty/));
    const first = () => (document.querySelector("tbody tr td") as HTMLElement).textContent;
    const a = first();
    fireEvent.click(screen.getByText(/Dead qty/));
    expect(first()).not.toBe(a);
  });
  it("search narrows the rows", async () => {
    mount();
    await waitFor(() => expect(document.querySelectorAll("tbody tr").length).toBe(120));
    fireEvent.change(screen.getByLabelText("Search these rows"), { target: { value: "ITEM-007" } });
    expect(document.querySelectorAll("tbody tr").length).toBe(1);
  });
  it("a location clicked above narrows the list to its rows (owner 2026-11-01)", async () => {
    mount("KL WAREHOUSE");
    await waitFor(() => expect(document.querySelectorAll("tbody tr").length).toBe(60));
    expect([...document.querySelectorAll("tbody tr")].every((tr) => tr.textContent.includes("KL WAREHOUSE"))).toBe(true);
  });
  it("blank-variant stock on a bound item carries a No variant marker so staff key the variant (owner 2026-12-02)", async () => {
    mount();
    await waitFor(() => expect(document.querySelectorAll("tbody tr").length).toBe(120));
    expect(screen.getAllByText(/^No variant: no order can take it/)).toHaveLength(1);
  });
  it("no sofa in the list, no Sofa set column", async () => {
    mount();
    await waitFor(() => expect(document.querySelectorAll("tbody tr").length).toBe(120));
    expect(screen.queryByText("Sofa set")).toBeNull();
  });
  it("a sofa set is its batch no: pieces of one batch in one warehouse share a label (owner 2026-12-01)", () => {
    const r = (itemCode: string, warehouse: string, valueSen: number, batches: string[]) => ({ category: "SOFA", itemCode, variantKey: "fabriccode=ez-001", warehouse, valueSen, batches });
    const a = r("XAMMAR-2A(RHF)", "KL SERVICE", 98750, ["2990-PO-2607-018"]);
    const b = r("XAMMAR-L(LHF)", "KL SERVICE", 98750, ["2990-PO-2607-018"]);
    const sameModelOtherBatch = r("XAMMAR-L(LHF)", "KL SERVICE", 99225, ["2990-PO-2610-041"]);
    const sets = sofaSets([a, b, sameModelOtherBatch]);
    expect(sets.get(a)).toEqual({ sortKey: "B|2990-PO-2607-018 · XAMMAR|KL SERVICE", label: "2990-PO-2607-018 · XAMMAR · 2 pcs · RM 1,975.00" });
    expect(sets.get(b)).toEqual(sets.get(a));
    expect(sets.get(sameModelOtherBatch)?.label).toBe("2990-PO-2610-041 · XAMMAR · 1 pc · RM 992.25");
  });
  it("one batch, two models: two sets (owner 2026-12-01: 5539 2A + L and 5535 2S)", () => {
    const r = (itemCode: string, valueSen: number) => ({ category: "SOFA", itemCode, variantKey: "", warehouse: "KL WAREHOUSE", valueSen, batches: ["2990-PO-2611-001"] });
    const a2 = r("5539-2A(LHF)", 100000); const l = r("5539-L(RHF)", 100000); const s2 = r("5535-2S", 80000);
    const sets = sofaSets([a2, l, s2]);
    expect(sets.get(a2)?.label).toBe("2990-PO-2611-001 · 5539 · 2 pcs · RM 2,000.00");
    expect(sets.get(l)).toEqual(sets.get(a2));
    expect(sets.get(s2)?.label).toBe("2990-PO-2611-001 · 5535 · 1 pc · RM 800.00");
  });
  it("no batch: falls back to model + variant in one warehouse; a bedframe gets no set", () => {
    const r = (itemCode: string, variantKey: string, warehouse: string, valueSen: number) => ({ category: "SOFA", itemCode, variantKey, warehouse, valueSen });
    const a = r("BLATT-3S", "fabriccode=em-05", "PUCHONG", 140800);
    const b = r("BLATT-STOOL", "fabriccode=em-05", "PUCHONG", 44000);
    const otherFabric = r("BLATT-3S", "fabriccode=em-07", "PUCHONG", 140800);
    const bed = { ...r("BLATT-1", "fabriccode=em-05", "PUCHONG", 1), category: "BEDFRAME" };
    const sets = sofaSets([a, b, otherFabric, bed]);
    expect(sets.get(a)?.label).toMatch(/^BLATT · .+ · 2 pcs · RM 1,848\.00$/);
    expect(sets.get(b)).toEqual(sets.get(a));
    expect(sets.get(otherFabric)?.sortKey).not.toBe(sets.get(a)?.sortKey);
    expect(sets.has(bed)).toBe(false);
  });
  it("one set prints as ONE row: codes joined, value summed, qty = complete sets, longest idle (owner 2026-12-01)", () => {
    const r = (itemCode: string, model: string, qty: number, valueSen: number, idleDays: number) => ({ category: "SOFA", itemCode, variantKey: "", warehouse: "KL SERVICE", name: null, qty, valueSen, idleDays, batches: ["2990-PO-2607-018"], _m: model });
    const rows = [r("XAMMAR-2A(RHF)", "X", 1, 98750, 57), r("XAMMAR-L(LHF)", "X", 1, 98750, 40), r("5535-2S", "5535", 1, 80000, 3)];
    const out = mergeSofaSets(rows, sofaSets(rows));
    expect(out.rows).toHaveLength(2);
    expect(out.rows[0]).toMatchObject({ itemCode: "XAMMAR-2A(RHF)+L(LHF)", qty: 1, valueSen: 197500, idleDays: 57 });
    expect(out.sets.get(out.rows[0]!)?.label).toBe("2990-PO-2607-018 · XAMMAR · 2 pcs · RM 1,975.00");
    expect(out.rows[1]).toMatchObject({ itemCode: "5535-2S", valueSen: 80000 });
  });
  it("the Excel sheet carries ringgit, not sen", () => {
    const sheet = stockHealthSheet([rows[0]!], [{ k: "value", label: "Value", value: (r) => r.valueSen, show: () => "" }]);
    expect(sheet[0]).toEqual({ Value: 1 });
  });
});
