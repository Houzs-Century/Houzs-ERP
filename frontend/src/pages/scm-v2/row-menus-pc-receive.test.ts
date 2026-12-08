/* Owner 2026-12-08: "GR = PCR" - every right-click entry on the Purchase
   Consignment Receive list is the Goods Received Note's, same order, same
   labels. Both menus come from one builder; this pins that they stay equal. */
import { describe, expect, test } from "vitest";
import type { RowMenuItem } from "../../lib/rowMenu";
import { grnRowMenu, pcReceiveRowMenu } from "./row-menus";

const labels = (m: RowMenuItem[]) => m.map((x) => (x.divider ? "-" : x.label));
const noop = () => {};

const RENAMES: Array<[pcr: string, grn: string, reason: string]> = [
  ["Transfer to Purchase Consignment Return", "Transfer to Purchase Return", "the return document of a PC Receive is a PC Return"],
  ["Cancel Purchase Consignment Receive", "Cancel Goods Received Note", "the document's own name"],
];
const NOT_ON_PCR_WITH_REASON: Array<[label: string, reason: string]> = [
  ["Put On Hold", "a PC Receive has no hold marker column, so the entry would write nothing (setHold is null)"],
  ["Take Off Hold", "a PC Receive has no hold marker column, so the entry would write nothing (setHold is null)"],
  ["Confirm", "a PC Receive has no Draft: it is posted when saved (POSTED / CLOSED / CANCELLED), so canPost is never true"],
];
const NOT_ON_PCR = NOT_ON_PCR_WITH_REASON.map(([label]) => label);

const grn = (status: string) => grnRowMenu<{ id: string; grn_number: string; status: string }>({
  open: noop, edit: noop, print: noop, transferToPi: noop, transferToPr: noop, post: noop, setHold: noop, cancel: noop,
  canBill: (r) => r.status === "POSTED", canPost: (r) => r.status === "DRAFT", canCancel: (r) => r.status !== "CANCELLED",
})({ id: "g", grn_number: "HC-GRN-1", status });

const pcr = (status: string, seen: string[] = []) => pcReceiveRowMenu<{ id: string; receive_number: string; status: string }>({
  open: () => seen.push("open"), edit: noop, print: (t) => seen.push(`print:${t.key}`),
  transferToPi: (r) => seen.push(`pi:${r.id}`), transferToPr: noop, post: noop, setHold: null, cancel: noop,
  canBill: (r) => r.status === "POSTED", canPost: () => false, canCancel: (r) => r.status === "POSTED",
})({ id: "p", receive_number: "2990-PCR-2611-001", status });

const normalise = (l: string[]) => {
  const out = l.map((x) => RENAMES.find(([a]) => a === x)?.[1] ?? x);
  return out.filter((x, i) => x !== "-" || (i > 0 && out[i - 1] !== "-"));
};
const withoutExceptions = (l: string[]) => {
  const out = l.filter((x) => !NOT_ON_PCR.includes(x));
  return out.filter((x, i) => x !== "-" || (i > 0 && out[i - 1] !== "-" && i < out.length - 1));
};

describe("the PC Receive row menu is the GRN row menu", () => {
  test("every difference from the GRN menu carries its reason", () => {
    for (const [, , reason] of RENAMES) expect(reason.length).toBeGreaterThan(10);
    for (const [, reason] of NOT_ON_PCR_WITH_REASON) expect(reason.length).toBeGreaterThan(10);
  });

  test("a posted receive offers exactly the posted GRN's entries, in the same order", () => {
    expect(normalise(labels(pcr("POSTED")))).toEqual(withoutExceptions(labels(grn("POSTED"))));
  });

  test("the entries are Open, Edit, Print, Transfer to Purchase Invoice, the return, Cancel", () => {
    expect(labels(pcr("POSTED"))).toEqual([
      "Open", "Edit", "Print", "-",
      "Transfer to Purchase Invoice", "Transfer to Purchase Consignment Return", "-",
      "Cancel Purchase Consignment Receive",
    ]);
  });

  test("a cancelled receive cannot be billed, like a cancelled GRN", () => {
    expect(labels(pcr("CANCELLED"))).not.toContain("Transfer to Purchase Invoice");
    expect(labels(grn("CANCELLED"))).not.toContain("Transfer to Purchase Invoice");
  });

  test("Transfer to Purchase Invoice and Print reach the row's own id", () => {
    const seen: string[] = [];
    const m = pcr("POSTED", seen);
    m.find((x) => x.label === "Transfer to Purchase Invoice")!.onClick();
    m.find((x) => x.label === "Print")!.onClick();
    expect(seen).toEqual(["pi:p", "print:p"]);
  });
});
