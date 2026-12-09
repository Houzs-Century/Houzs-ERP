import type { SourceChain } from "./sourceChain";
/** A READY line's projected source, as GET /mfg-sales-orders/:docNo/coverage returns it
 *  (backend source-po-trace.ts ReadySourceChip). consignment = a PC Receive's goods
 *  (`doc` is the PCR); stock = goods with no PO or stock-in document, in `warehouse`. */
export type ReadySourceChip = {
  po: string | null;
  qty: number;
  kind: "po" | "adjustment" | "consignment" | "stock";
  doc?: string | null;
  label?: string | null;
  warehouse?: string | null;
};

export const BOUGHT_FOR_NOT_USED = "Bought for, not used";

/** A chip that names WHERE the goods are (a PC Receive, or plain stock), not a PO or a document batch. */
export const isPlaceChip = (r: ReadySourceChip): boolean => r.kind === "consignment" || r.kind === "stock";

/** "2990-PCR-2612-004 · Consignment", "Stock · KL WAREHOUSE". Desktop and phone both print this. */
export function placeChipText(r: ReadySourceChip): string {
  if (r.kind === "consignment") return `${r.doc ?? "PC Receive"} · Consignment`;
  return `Stock · ${r.warehouse ?? "warehouse"}`;
}

export function placeChipTitle(r: ReadySourceChip): string {
  if (r.kind === "consignment") {
    return `READY from the supplier's consignment goods received on ${r.doc ?? "a PC Receive"}. A live projection of the lot a Delivery Order posted now would take; the Delivery Order decides.`;
  }
  return `READY from stock in ${r.warehouse ?? "the warehouse"} that came in with no purchase order. A live projection of the lot a Delivery Order posted now would take; the Delivery Order decides.`;
}

/** Plain text of one ready chip, for exports and search. */
export function readyChipText(r: ReadySourceChip): string {
  if (isPlaceChip(r)) return placeChipText(r);
  return r.po ?? r.label ?? r.doc ?? "STOCK ADJ";
}

type LineFields = {
  bound_source_pos?: string[];
  ready_source_pos?: ReadySourceChip[];
  stock_state?: "stock" | "po" | "shortage" | null;
  stock_status?: string | null;
  stock_status_effective?: "READY" | "PARTIAL" | "PENDING" | null;
  delivered_qty?: number | null;
  remaining_qty?: number | null;
};

/** The line's own PO no longer supplies it: the line is READY, the projection says
 *  what a DO would take, and none of that is the bound PO. Then the ready source
 *  shows and the bound PO reads "Bought for, not used" (owner 2026-12-08). */
export function boundPoNotUsed(l: LineFields): boolean {
  const bound = l.bound_source_pos ?? [];
  if (bound.length === 0) return false;
  if ((l.delivered_qty ?? 0) > 0 && (l.remaining_qty ?? null) === 0) return false;
  const ready = l.stock_status_effective === "READY" || l.stock_state === "stock" || (l.stock_status ?? "").toUpperCase() === "READY";
  if (!ready) return false;
  const chips = l.ready_source_pos ?? [];
  return chips.length > 0 && !chips.some((r) => r.po != null && bound.includes(r.po));
}

/** What a fully delivered line shows (owner 2026-12-09): the goods its Delivery
 *  Orders actually took, as shipped chains, and each bound PO none of them came
 *  from as "Bought for, not used". Null while the line is not fully shipped or no
 *  shipped chain is known, so the bound / READY rules above stand. Desktop
 *  SoSourceChips and the phone SO row both read this. */
export function deliveredSource(l: LineFields & { source_chains?: readonly SourceChain[] | null }): {
  chains: SourceChain[];
  notUsedPos: string[];
} | null {
  const fullyShipped = (l.delivered_qty ?? 0) > 0 && (l.remaining_qty ?? null) === 0;
  if (!fullyShipped) return null;
  const chains = (l.source_chains ?? []).filter((c) => c.state === "shipped");
  if (chains.length === 0) return null;
  const shippedPos = new Set(chains.filter((c) => c.origin.kind === "PO" && c.origin.docNo).map((c) => c.origin.docNo as string));
  return { chains, notUsedPos: (l.bound_source_pos ?? []).filter((po) => !shippedPos.has(po)) };
}
