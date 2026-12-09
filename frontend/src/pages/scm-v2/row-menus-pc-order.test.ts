import { describe, expect, test } from "vitest";
import type { RowMenuItem } from "../../lib/rowMenu";
import { pcOrderRowMenu, purchaseOrderRowMenu } from "./row-menus";
import { pcOrderCanCancel, pcOrderCanReceive } from "./PurchaseConsignmentOrders";

const labels = (m: RowMenuItem[]) => m.map((x) => (x.divider ? "-" : x.label));
const noop = () => {};

const RENAMES: Array<[pco: string, po: string, reason: string]> = [
  ["Transfer to Consignment Receive", "Transfer to Goods Received", "a PC Order is received on a PC Receive, not a GRN"],
  ["Cancel Purchase Consignment Order", "Cancel Purchase Order", "the document's own name"],
  ["Cancel Purchase Consignment Order", "Request cancellation", "a PC Order has no cancellation request flow, it cancels directly until it has a live receive"],
];
const NOT_ON_PCO_WITH_REASON: Array<[label: string, reason: string]> = [
  ["Put On Hold", "a PC Order has no hold marker column, so the entry would write nothing (setHold is null)"],
  ["Take Off Hold", "a PC Order has no hold marker column, so the entry would write nothing (setHold is null)"],
];
const NOT_ON_PCO = NOT_ON_PCO_WITH_REASON.map(([label]) => label);

const po = (status: string) => purchaseOrderRowMenu<{ id: string; po_number: string; status: string }>({
  open: noop, edit: noop, copyAsNew: noop, print: noop, transferToGrn: noop, setHold: noop, cancel: noop,
  canReceive: (r) => r.status === "SUBMITTED" || r.status === "PARTIALLY_RECEIVED",
  canCancel: (r) => r.status !== "CANCELLED" && r.status !== "RECEIVED",
  isDraft: (r) => r.status === "DRAFT",
})({ id: "o", po_number: "HC-PO-1", status });

const pco = (status: string, hasChildren = false, seen: string[] = []) =>
  pcOrderRowMenu<{ id: string; pc_number: string; status: string; has_children: boolean }>({
    open: () => seen.push("open"), edit: () => seen.push("edit"), copyAsNew: () => seen.push("copy"),
    print: (t) => seen.push(`print:${t.doc}:${t.key}`), transferToReceipt: (r) => seen.push(`receive:${r.id}`),
    setHold: null, cancel: () => seen.push("cancel"),
    canReceive: pcOrderCanReceive, canCancel: pcOrderCanCancel, isDraft: (r) => r.status === "DRAFT",
  })({ id: "p", pc_number: "2990-PCO-2612-001", status, has_children: hasChildren });

const poAsPco = (l: string[]) => {
  const out = l.filter((x) => !NOT_ON_PCO.includes(x)).map((x) => RENAMES.find(([, b]) => b === x)?.[0] ?? x);
  return out.filter((x, i) => x !== "-" || (i > 0 && out[i - 1] !== "-" && i < out.length - 1));
};

describe("the PC Order row menu is the Purchase Order row menu", () => {
  test("every difference from the PO menu carries its reason", () => {
    for (const [, , reason] of RENAMES) expect(reason.length).toBeGreaterThan(10);
    for (const [, reason] of NOT_ON_PCO_WITH_REASON) expect(reason.length).toBeGreaterThan(10);
  });

  for (const status of ["DRAFT", "SUBMITTED", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"]) {
    test(`${status}: the same entries in the same order as a ${status} PO`, () => {
      expect(labels(pco(status))).toEqual(poAsPco(labels(po(status))));
    });
  }

  test("a submitted PC Order: Open, Edit, Copy as new, Print, receive, cancel", () => {
    expect(labels(pco("SUBMITTED"))).toEqual([
      "Open", "Edit", "Copy as new", "Print", "-",
      "Transfer to Consignment Receive", "-",
      "Cancel Purchase Consignment Order",
    ]);
  });

  test("Print prints the PC Order itself; the receive entry opens the receive for this order", () => {
    const seen: string[] = [];
    const menu = pco("SUBMITTED", false, seen);
    menu.find((m) => m.label === "Print")?.onClick();
    menu.find((m) => m.label === "Transfer to Consignment Receive")?.onClick();
    expect(seen).toEqual(["print:pco:p", "receive:p"]);
  });

  test("a PC Order with a live receive cannot be cancelled from the menu", () => {
    expect(labels(pco("SUBMITTED", true))).not.toContain("Cancel Purchase Consignment Order");
  });
});
