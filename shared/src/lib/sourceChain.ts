/* Where a line's goods came from, as a chain of documents (owner 2026-12-02:
   "a PO is only one source"). The backend (stock-source-chain.ts) returns
   `source_chains` on DO and SO lines; this is the ONE place that turns them into
   display parts, read by the desktop chips (components/SourceChainChips.tsx)
   and the phone row (mobile/source-chips.tsx).

   The PO chips the surfaces already show stay the PO authority (source-po-trace
   decides them, including the hard-bound rule). A chain adds what they lacked:
   the GRN and the transfers / returns behind a PO, and the document number for
   goods that came in with no PO (adjustment, stock take, older stock), in place
   of the old generic "STOCK ADJ". PURE. */

export type SourceDocRef = { docNo: string | null; docId: string | null };
export type SourceChain = {
  origin: SourceDocRef & { kind: "PO" | "ADJUSTMENT" | "STOCK_TAKE" | "CONSIGNMENT" | "STOCK" | "OTHER"; label: string | null };
  grn: SourceDocRef | null;
  via: Array<SourceDocRef & { kind: "STOCK_TRANSFER" | "DELIVERY_RETURN" }>;
  qty: number;
  state: "shipped" | "allocated";
};

export type ChainDocKind = SourceChain["origin"]["kind"] | "GRN" | "STOCK_TRANSFER" | "DELIVERY_RETURN";

export type ChainPart = {
  role: "origin" | "grn" | "via";
  kind: ChainDocKind;
  text: string;
  docId: string | null;
  title: string;
};

export type DisplayChain = { key: string; parts: ChainPart[]; qty: number; allocated: boolean };

/** Desktop page of each document kind; a kind with no page renders as a plain chip. */
export const DOC_ROUTE: Partial<Record<ChainDocKind, (id: string) => string>> = {
  PO: (id) => `/scm/purchase-orders/${encodeURIComponent(id)}`,
  GRN: (id) => `/scm/grns/${encodeURIComponent(id)}`,
  ADJUSTMENT: (id) => `/scm/stock-adjustments/${encodeURIComponent(id)}`,
  STOCK_TAKE: (id) => `/scm/stock-takes/${encodeURIComponent(id)}`,
  CONSIGNMENT: (id) => `/scm/purchase-consignment-receives/${encodeURIComponent(id)}`,
  STOCK_TRANSFER: (id) => `/scm/stock-transfers/${encodeURIComponent(id)}`,
  DELIVERY_RETURN: (id) => `/scm/delivery-returns/${encodeURIComponent(id)}`,
};

/** Phone module of each document kind (MobileApp MODULE_CONFIGS keys). */
export const DOC_MOBILE_MODULE: Partial<Record<ChainDocKind, string>> = {
  PO: "mfg-purchase-orders",
  GRN: "grns",
  ADJUSTMENT: "stock-adjustments",
  STOCK_TAKE: "stock-takes",
  CONSIGNMENT: "purchase-consignment-receives",
  STOCK_TRANSFER: "stock-transfers",
  DELIVERY_RETURN: "delivery-returns",
};

export const docHref = (p: ChainPart): string | null => (p.docId ? DOC_ROUTE[p.kind]?.(p.docId) ?? null : null);

const ORIGIN_TITLE: Record<SourceChain["origin"]["kind"], string> = {
  PO: "Source purchase order — the goods were bought on this PO.",
  ADJUSTMENT: "Source stock adjustment — the goods entered stock on this adjustment, with no purchase order.",
  STOCK_TAKE: "Source stock take — the goods were found in this stock count, with no purchase order.",
  CONSIGNMENT: "The supplier's consignment goods, received on this PC Receive.",
  STOCK: "Stock in this warehouse that came in with no purchase order.",
  OTHER: "Older stock — the source document this stock lot records.",
};

function originText(origin: SourceChain["origin"]): string {
  if (origin.kind === "CONSIGNMENT") return `${origin.docNo ?? "PC Receive"} · Consignment`;
  if (origin.kind === "STOCK") return `Stock · ${origin.label ?? "warehouse"}`;
  return origin.docNo ?? origin.label ?? "Source not recorded";
}

const VIA_TITLE: Record<SourceChain["via"][number]["kind"], string> = {
  STOCK_TRANSFER: "Moved by this stock transfer — the goods keep their original batch.",
  DELIVERY_RETURN: "Came back on this delivery return — the goods keep the batch they first shipped from.",
};

function partsOf(origin: SourceChain["origin"], grn: SourceDocRef | null, via: SourceChain["via"]): ChainPart[] {
  const parts: ChainPart[] = [{
    role: "origin",
    kind: origin.kind,
    text: originText(origin),
    docId: origin.docId,
    title: ORIGIN_TITLE[origin.kind],
  }];
  if (grn?.docNo) parts.push({ role: "grn", kind: "GRN", text: grn.docNo, docId: grn.docId, title: "Goods received note — where the PO's goods were received." });
  for (const v of via) {
    if (v.docNo) parts.push({ role: "via", kind: v.kind, text: v.docNo, docId: v.docId, title: VIA_TITLE[v.kind] });
  }
  return parts;
}

const uniqBy = <T,>(xs: T[], key: (x: T) => string): T[] => {
  const seen = new Set<string>();
  return xs.filter((x) => (seen.has(key(x)) ? false : (seen.add(key(x)), true)));
};

/** The chains a line shows: one per PO chip the surface already decided (with
 *  that PO's GRN and transfers / returns, when a chain names it), then every
 *  no-PO source. With no PO chips at all, the PO chains show as they are. */
export function displayChains(pos: readonly string[], chains: readonly SourceChain[] | null | undefined): DisplayChain[] {
  const list = chains ?? [];
  const out: DisplayChain[] = [];
  for (const po of pos) {
    const named = list.filter((c) => c.origin.kind === "PO" && c.origin.docNo === po);
    const first = named.at(0);
    const via = uniqBy(named.flatMap((c) => c.via), (v) => `${v.kind}:${v.docNo}`);
    out.push({
      key: `po:${po}`,
      parts: partsOf({ kind: "PO", docNo: po, docId: first?.origin.docId ?? null, label: null }, first?.grn ?? null, via),
      qty: named.reduce((s, c) => s + c.qty, 0),
      allocated: named.length > 0 && named.every((c) => c.state === "allocated"),
    });
  }
  const rest = list.filter((c) => c.origin.kind !== "PO" || pos.length === 0);
  for (const c of rest) {
    const parts = partsOf(c.origin, c.grn, c.via);
    out.push({ key: `${c.state}:${parts.map((p) => p.text).join(">")}`, parts, qty: c.qty, allocated: c.state === "allocated" });
  }
  return uniqBy(out, (d) => d.key);
}

/** True when a chain already names a no-PO source, so the generic "STOCK ADJ" chip is not needed. */
export const chainsNameNoPoSource = (chains: readonly SourceChain[] | null | undefined): boolean =>
  (chains ?? []).some((c) => c.origin.kind !== "PO");

/** "HC-PO-2607-018 (HC-GRN-2607-004) via HC-ST-2612-004" — one line of text, for a PDF or a tooltip. */
export function chainText(d: DisplayChain): string {
  const origin = d.parts.find((p) => p.role === "origin")?.text ?? "";
  const grn = d.parts.find((p) => p.role === "grn")?.text;
  const via = d.parts.filter((p) => p.role === "via").map((p) => p.text);
  return `${origin}${grn ? ` (${grn})` : ""}${via.length ? ` via ${via.join(", ")}` : ""}`;
}

/** The chains an SO line shows, beside the chips it already has (desktop
 *  SoSourceChips and the phone SO row read this one rule):
 *    - a line with its own bound PO keeps that PO; chains add only no-PO sources it shipped;
 *    - otherwise every shipped chain, plus the allocated batch while nothing READY is projected. */
export function soLineChains(
  chains: readonly SourceChain[] | null | undefined,
  o: { bound: boolean; fullyShipped: boolean; readyCount: number },
): SourceChain[] {
  const shipped = (chains ?? []).filter((c) => c.state === "shipped");
  if (o.bound) return shipped.filter((c) => c.origin.kind !== "PO");
  const allocated = o.fullyShipped || o.readyCount > 0 ? [] : (chains ?? []).filter((c) => c.state === "allocated");
  return [...shipped, ...allocated];
}
