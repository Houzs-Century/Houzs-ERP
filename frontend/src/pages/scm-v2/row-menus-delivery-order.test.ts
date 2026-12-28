import { describe, expect, test, vi } from "vitest";
import type { RowMenuItem } from "../../lib/rowMenu";
import { deliveryOrderRowMenu } from "./row-menus";
import { DO_STOCK_OUT_STATES } from "../../vendor/shared/do-shipped-states";

type Row = { status?: string | null; id: string; do_number: string; so_doc_no?: string | null; delivery_type?: string | null };
const labels = (m: RowMenuItem[]) => m.map((x) => (x.divider ? "—" : x.label));

const menu = deliveryOrderRowMenu<Row>({
  open: vi.fn(), edit: vi.fn(), print: vi.fn(), transferToSi: vi.fn(), transferToDr: vi.fn(),
  confirm: vi.fn(), setStatus: vi.fn(), setHold: vi.fn(), cancel: vi.fn(),
  canInvoice: () => false, canReturn: () => false, canConfirm: () => false, canCancel: () => false,
  canSetStatus: () => true,
});
const at = (status: string) => labels(menu({ id: "d1", do_number: "DO-1", status }));
const MARKS = ["Mark Loaded", "Mark In Transit", "Mark Delivered"];

describe("DO row menu — no move back from Delivered", () => {
  test.each(["DELIVERED", "SIGNED", "INVOICED", "delivered"])("%s offers none of the status marks", (s) => {
    const l = at(s);
    for (const m of MARKS) expect(l).not.toContain(m);
  });

  test("a row on the road still gets its marks", () => {
    const l = at("DISPATCHED");
    expect(l).toContain("Mark In Transit");
    expect(l).toContain("Mark Delivered");
    expect(l).not.toContain("Mark Loaded");
  });
});

describe("DO row menu: only the courier moves a postage DO", () => {
  const all = deliveryOrderRowMenu<Row>({
    open: vi.fn(), edit: vi.fn(), print: vi.fn(), transferToSi: vi.fn(), transferToDr: vi.fn(),
    confirm: vi.fn(), setStatus: vi.fn(), setHold: vi.fn(), cancel: vi.fn(),
    canInvoice: () => true, canReturn: () => true, canConfirm: () => true, canCancel: () => true, canSetStatus: () => true,
  });
  const of = (status: string, delivery_type: string | null) => labels(all({ id: "d1", do_number: "DO-1", status, delivery_type }));

  test.each(DO_STOCK_OUT_STATES)("%s offers no status move and no cancel", (s) => {
    const l = of(s, "POSTAGE");
    for (const m of [...MARKS, "Confirm", "Cancel Delivery Order"]) expect(l).not.toContain(m);
    expect(l).toContain("Edit");
  });

  test("a draft keeps Cancel only; a lorry draft keeps both", () => {
    expect(of("DRAFT", "POSTAGE")).toContain("Cancel Delivery Order");
    expect(of("DRAFT", "POSTAGE")).not.toContain("Confirm");
    expect(of("DRAFT", null)).toEqual(expect.arrayContaining(["Confirm", "Cancel Delivery Order"]));
  });
});
