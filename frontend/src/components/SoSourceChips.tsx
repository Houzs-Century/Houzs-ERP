// SoSourceChips — the ONE renderer for a Sales-Order line's "Incoming PO" /
// source cell, shared by the SO list drill-down (MfgSalesOrdersListV2), the SO
// detail page (SalesOrderDetailV2) and the ?edit=1 editor (SalesOrderDetail).
// Owner 2026-08-01: SO / DO / SI / GRN must show IDENTICAL source-PO data for
// the same order — the backend resolves through one lib (source-po-trace.ts),
// and this component is the one place the SO side turns that payload into
// pixels, so a styling or precedence fix lands on every surface at once.
//
// Precedence per line (all can coexist on a partially-shipped line):
//   1. shipped_source_pos — the PO(s) the DELIVERED goods actually came from
//      (consumption → lot → batch_no, GRN-healed). Durable, survives delivery.
//   2. STOCK ADJ — shipped and/or allocated from a PO-less stock ADJUSTMENT
//      (free gift / cancel add-back). Explained, never a blank.
//   3. ready_source_pos — the READY (allocated, un-shipped) trace: sofa's
//      stored allocated_batch_no, non-sofa's FIFO projection over the bucket's
//      open lots in the engine's own consumption order. Answers "this READY
//      line will draw from PO X" before any DO exists.
//   4. coverage_po (+ ETA) — the MRP incoming-PO coverage for the un-arrived
//      remainder (stock_state === 'po').
//   Nothing at all → a dash.
//
// This is a DETAIL/DRILL surface — every chip renders (the "+N" ChipOverflow
// rule applies to LIST header cells only).

import { transferPendingSentence } from "../vendor/scm/lib/transfer-pending";
import { showDeliveredQty, sourcePoTitle, StockAdjChip } from "./DocumentLinesExpansion";
import { BindingChip } from "./BindingChip";
import { DsTakeNote, dsTakeBatches } from "./DsTakeNote";
import { type CoverageState, coveragePlaceholder } from "./coverage-state";
import { cn, formatDate } from "../lib/utils";
import { PO_CELL_MAX, poCellChips, type SoPoChipRow } from "../lib/soPoChips";
import { soLineChains, type SourceChain } from "../lib/sourceChain";
import { SourceChainChips } from "./SourceChainChips";
import { BOUGHT_FOR_NOT_USED, boundPoNotUsed, deliveredSource, isPlaceChip, placeChipText, placeChipTitle, type ReadySourceChip } from "../lib/soLineSource";

export type { ReadySourceChip } from "../lib/soLineSource";

export type SoLineSourceFields = {
  item_group?: string | null;
  stock_status?: string | null;
  stock_state?: "stock" | "po" | "shortage" | null;
  stock_status_effective?: "READY" | "PARTIAL" | "PENDING" | null;
  coverage_po?: string | null;
  coverage_eta?: string | null;
  /** The line's OWN incoming PO(s) — the PO raised against this so_item. On the
   *  SO surface this WINS over the shipped-batch trace below (owner 2026-09-22):
   *  the chip must name this order's PO, not the PO whose FIFO batch the goods
   *  happened to ship from (shared stock can pull another order's lot). Absent
   *  (no PO raised for the line) falls through to the shipped/ready/coverage
   *  trace, so a stock-only line still shows where its goods came from. */
  bound_source_pos?: string[];
  bound_source_po_etas?: Record<string, string>;
  shipped_source_pos?: string[];
  shipped_source_adj?: boolean;
  ready_source_pos?: ReadySourceChip[];
  ds_pieces?: Array<{ dsNo: string; qty: number }>;
  /** Owner 2026-12-02: the document chain behind the goods (lib/sourceChain.ts). */
  source_chains?: SourceChain[];
  delivered_qty?: number | null;
  remaining_qty?: number | null;
  /** WHY this line can never read READY, when the reason is WHERE it stands —
   *  a display / showroom / service warehouse (owner ruling 2026-09-08). The
   *  server composes the sentence; both surfaces render it verbatim. */
  non_selling_warehouse?: {
    code: string | null; name: string | null; type: string | null; notice: string;
  } | null;
  /** HC-0159: the order has no Processing Date, so no stock is set aside for any line. */
  awaiting_processing_date?: boolean;
  /** Owner 2026-12-15: number of the unacknowledged stock transfer this line's stock came in on. */
  transfer_pending?: string | null;
  /** Owner 2026-12-02: 'po' = hard binding (own PO), 'stock' = soft binding. */
  binding_kind?: "po" | "stock" | null;
  binding_ref?: string | null;
};

/* 2990-parity stock pill (one home — formerly drillStock in the SO list):
   fully shipped → DELIVERED; on-hand → READY; partially covered → PARTIAL;
   else PENDING. SERVICE lines carry no physical stock, so a service is
   inherently available → always READY (owner 2026-07-24). */
export function soLineStockPill(l: SoLineSourceFields): { label: string; cls: string } | null {
  if ((l.item_group ?? "").toUpperCase().includes("SERVICE"))
    return { label: "READY", cls: "bg-synced-bg text-synced" };
  const shipped = (l.delivered_qty ?? 0) > 0 && (l.remaining_qty ?? null) === 0;
  if (shipped) return { label: "DELIVERED", cls: "bg-surface-dim text-ink-muted" };
  const effective = l.stock_status_effective
    ?? (l.stock_state === "stock" || l.stock_status === "READY" ? "READY"
      : l.stock_status === "PARTIAL" ? "PARTIAL" : "PENDING");
  if (effective === "READY") return { label: "READY", cls: "bg-synced-bg text-synced" };
  if (effective === "PARTIAL") return { label: "PARTIAL", cls: "bg-warning-bg text-warning-text" };
  return { label: "PENDING", cls: "bg-surface-dim text-ink-muted" };
}

export function SoStockPill({ line }: { line: SoLineSourceFields }) {
  const stock = soLineStockPill(line);
  if (!stock) return <span className="text-[11px] text-ink-muted">—</span>;
  const ns = line.non_selling_warehouse ?? null;
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <span className="inline-flex items-center gap-1">
        <span
          className={
            "inline-block rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider " +
            stock.cls
          }
        >
          {stock.label}
        </span>
        {(stock.label === "READY" || stock.label === "PARTIAL") && (
          <BindingChip kind={line.binding_kind} bindingRef={line.binding_ref} />
        )}
      </span>
      {ns ? (
        <span
          className="text-[9px] font-semibold uppercase leading-tight tracking-wide text-warning-text"
          title={ns.notice}
        >
          {ns.code ?? ns.name ?? "Display"} — transfer to sell
        </span>
      ) : line.awaiting_processing_date && stock.label === "PENDING" ? (
        <span
          className="text-[9px] font-semibold uppercase leading-tight tracking-wide text-warning-text"
          title="Stock is only set aside once the order has a Processing Date."
        >
          No Processing Date
        </span>
      ) : null}
      {(stock.label === "READY" || stock.label === "PARTIAL") && dsTakeBatches(line.binding_ref, line.ds_pieces).map((b) => <DsTakeNote key={b} batch={b} />)}
      {line.transfer_pending && (
        <span
          data-testid="transfer-pending-note"
          className="whitespace-normal text-[9px] font-semibold uppercase leading-tight tracking-wide text-warning-text"
          title={transferPendingSentence(line.transfer_pending)}
        >
          Transfer not received
        </span>
      )}
    </span>
  );
}

const chipBase =
  "rounded border border-border-subtle bg-surface-2 px-1.5 py-0.5 font-docno text-[11px] font-semibold text-accent-ink";

/* Soft-until-DO (Decision, docs/modules/purchase-order.md 2026-08-06): only a
   SHIPPED source is anchored history and earns the solid chip. READY
   projections and incoming MRP coverage are floating — live, recomputed on
   every view — so they wear the dashed identity the other surfaces use. */
const EtaLine = ({ eta }: { eta: string }) => (
  <span className="text-[10px] font-normal text-ink-muted">ETA {formatDate(eta)}</span>
);

const floatingChipBase =
  "rounded border border-dashed border-border px-1.5 py-0.5 font-docno text-[11px] font-semibold text-ink-secondary";

const boughtNotUsedBase =
  "rounded border border-border-subtle bg-surface-dim px-1.5 py-0.5 font-docno text-[11px] font-semibold text-ink-muted";

function ReadyChips({ chips, shippedCount }: { chips: ReadySourceChip[]; shippedCount: number }) {
  const poChips = chips.filter((r) => r.kind === "po" && r.po);
  const docChips = chips.filter((r) => r.kind === "adjustment" && r.doc);
  const placeChips = chips.filter(isPlaceChip);
  return (
    <>
      {placeChips.map((r) => (
        <span key={`p-${r.kind}-${r.doc ?? r.warehouse ?? ""}`} data-testid="so-source-place" title={placeChipTitle(r)} className={floatingChipBase}>
          {placeChipText(r)}
          {showDeliveredQty(r.qty, chips.length + shippedCount) && <span className="text-ink-muted">{` x${r.qty}`}</span>}
        </span>
      ))}
      {poChips.map((r) => (
        <span
          key={`r-${r.po}`}
          title={`${sourcePoTitle(r.po as string)} READY — a live FIFO projection of the batch the delivery would consume, recomputed on every view; the Delivery Order decides the actual batch.`}
          className={floatingChipBase}
        >
          {r.po}
          {showDeliveredQty(r.qty, poChips.length + shippedCount) && (
            <span className="text-ink-muted">{` x${r.qty}`}</span>
          )}
        </span>
      ))}
      {docChips.map((r) => (
        <span
          key={`d-${r.label ?? ""}-${r.doc}`}
          title={`READY — stock that entered with no purchase order, on ${r.doc}${r.label ? ` (batch ${r.label})` : ""}. A live FIFO projection; the Delivery Order decides the actual batch.`}
          className={floatingChipBase}
        >
          {r.label ?? r.doc}
          {r.label && <span className="font-normal text-ink-muted">{` · ${r.doc}`}</span>}
          {showDeliveredQty(r.qty, chips.length + shippedCount) && (
            <span className="text-ink-muted">{` x${r.qty}`}</span>
          )}
        </span>
      ))}
    </>
  );
}

export function SoSourceChips({
  line,
  coverage,
}: {
  line: SoLineSourceFields;
  /* REQUIRED (coverage-state.tsx). Chips 3 and 4 read `ready_source_pos` and
     `coverage_po`, which the detail payload hard-codes empty and a SECOND query
     fills (docs/bugs/0596). Until it lands this cell used to print a bare dash —
     "nothing is on the way" — which is a claim, not a blank. Owner 2026-09-02:
     「我以为是 bugs」. */
  coverage: CoverageState;
}) {
  /* The line's OWN incoming PO wins on the SO surface (owner 2026-09-22): a bound
     PO is what THIS order raised for the line. The shipped-batch trace — the PO
     whose FIFO lot the goods physically came out of, which on shared stock can be
     ANOTHER order's PO — stays on the DO / SI surfaces, not here. */
  const delivered = deliveredSource(line);
  if (delivered) {
    return (
      <span className="flex min-w-0 flex-wrap items-center gap-1" data-testid="so-source-delivered">
        <SourceChainChips pos={[]} chains={delivered.chains} />
        {delivered.notUsedPos.map((po) => (
          <span
            key={`b-${po}`}
            data-testid="so-source-bought-not-used"
            title={`${sourcePoTitle(po)} This order's purchase order for this line. The Delivery Order took other goods, so this PO did not supply it.`}
            className={cn(boughtNotUsedBase, "inline-flex flex-col")}
          >
            {po}
            <span className="text-[10px] font-normal">{BOUGHT_FOR_NOT_USED}</span>
          </span>
        ))}
      </span>
    );
  }
  const boundPos = line.bound_source_pos ?? [];
  const fullyShipped = (line.delivered_qty ?? 0) > 0 && (line.remaining_qty ?? null) === 0;
  const noPoShipped = soLineChains(line.source_chains, { bound: true, fullyShipped, readyCount: 0 });
  if (boundPos.length > 0) {
    const notUsed = boundPoNotUsed(line);
    return (
      <span className="flex min-w-0 flex-wrap items-center gap-1">
        {notUsed && <ReadyChips chips={line.ready_source_pos ?? []} shippedCount={0} />}
        {boundPos.map((po) => notUsed ? (
          <span
            key={`b-${po}`}
            data-testid="so-source-bought-not-used"
            title={`${sourcePoTitle(po)} This order's purchase order for this line. The line is READY from other goods, so this PO does not supply it.`}
            className={cn(boughtNotUsedBase, "inline-flex flex-col")}
          >
            {po}
            <span className="text-[10px] font-normal">{BOUGHT_FOR_NOT_USED}</span>
          </span>
        ) : (
          <span
            key={`b-${po}`}
            title={`${sourcePoTitle(po)} This order's purchase order for this line.`}
            className={cn(chipBase, "inline-flex flex-col")}
          >
            {po}
            {line.bound_source_po_etas?.[po] && <EtaLine eta={line.bound_source_po_etas[po]} />}
          </span>
        ))}
        {noPoShipped.length > 0 && <SourceChainChips pos={[]} chains={noPoShipped} />}
        {line.shipped_source_adj && noPoShipped.length === 0 && <StockAdjChip />}
      </span>
    );
  }

  const shippedPos = line.shipped_source_pos ?? [];
  const shippedSet = new Set(shippedPos);
  const readyChips = fullyShipped
    ? []
    : (line.ready_source_pos ?? []).filter((r) => !(r.po && shippedSet.has(r.po)));
  const readyPoChips = readyChips.filter((r) => r.kind === "po" && r.po);
  const readyDocChips = readyChips.filter((r) => r.kind === "adjustment" && r.doc);
  const readyPlaceChips = readyChips.filter(isPlaceChip);
  const chainList = soLineChains(line.source_chains, { bound: false, fullyShipped, readyCount: readyChips.length });
  const anyAdj = (Boolean(line.shipped_source_adj) && noPoShipped.length === 0)
    || readyChips.some((r) => r.kind === "adjustment" && !r.doc);
  const incomingPo = line.stock_state === "po" && line.coverage_po ? line.coverage_po : null;
  const showIncoming = incomingPo && !shippedSet.has(incomingPo) && !readyPoChips.some((r) => r.po === incomingPo);

  if (shippedPos.length === 0 && readyPoChips.length === 0 && readyDocChips.length === 0 && readyPlaceChips.length === 0 && chainList.length === 0 && !anyAdj && !incomingPo) {
    return coveragePlaceholder(coverage) ?? <span className="text-[11px] text-ink-muted">—</span>;
  }
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {chainList.length > 0 ? (
        <SourceChainChips pos={shippedPos} chains={chainList} />
      ) : shippedPos.map((po) => (
        <span
          key={`s-${po}`}
          title={`${sourcePoTitle(po)} The delivered goods physically shipped from this PO's batch.`}
          className={chipBase}
        >
          {po}
        </span>
      ))}
      <ReadyChips chips={readyChips} shippedCount={shippedPos.length} />
      {anyAdj && <StockAdjChip />}
      {showIncoming && (
        <span
          title="Incoming — live MRP coverage for the un-arrived remainder, recomputed on every view; it moves as demand moves."
          className={cn(floatingChipBase, "inline-flex flex-col whitespace-nowrap font-mono")}
        >
          {incomingPo}
          {line.coverage_eta && <EtaLine eta={line.coverage_eta} />}
        </span>
      )}
    </span>
  );
}

/* SO LIST "PO No." cell (2026-08-11) — a LIST surface, so unlike the drill
   above it caps and shows a "+N". Two chip identities, never conflated:

     solid  a GOODS SOURCE (`source_po_union`) — shipped consumed batch or
            READY allocation. "他拿的货是谁的货".
     muted  a RAISED PO (`converted_po_nos`) — this SO's lines were converted
            into that purchase order. Procurement provenance, the same muted
            dress the "bought for" chips wear on the purchase-doc rows.

   The raised arm is visible because both source arms need EXECUTION (a DO line,
   or an open lot that still resolves to a PO). A CONFIRMED order that has not
   shipped satisfies neither, so the cell used to render "—" — with the raised
   PO hidden in a tooltip ON the em-dash — for documents whose own Relationship
   Map named a purchase order. Mobile twin: `SourcePosRowMobile`'s `raised`
   slot in mobile/source-chips.tsx. Keep the two in lockstep. */
export function SoListPoCell({ row }: { row: SoPoChipRow }) {
  const { source, all } = poCellChips(row);
  if (all.length === 0 && !row.source_po_adj) return <span className="text-ink-muted">—</span>;
  const shown = all.slice(0, PO_CELL_MAX);
  const hidden = all.length - shown.length;
  const raisedTone =
    "rounded border border-border-subtle bg-surface-dim px-1.5 py-0.5 font-docno text-[11px] font-semibold text-ink-secondary";
  return (
    <div className="flex flex-wrap gap-1">
      {shown.map((n) => (source.includes(n) ? (
        <span
          key={n}
          title={`Source PO ${n} — the goods on this order come from this purchase order (shipped batch or READY allocation).`}
          className="rounded bg-primary-soft px-1.5 py-0.5 font-docno text-[11px] font-semibold text-primary-ink"
        >
          {n}
        </span>
      ) : (
        <span
          key={n}
          title={`Raised PO ${n} — this order's lines were converted into this purchase order. Procurement provenance: the goods have not been drawn from stock yet, so it is not (yet) a goods source.`}
          className={raisedTone}
        >
          {n}
        </span>
      )))}
      {hidden > 0 && (
        <span title={`All purchase orders on this sales order: ${all.join(", ")}`} className={raisedTone}>
          {`+${hidden}`}
        </span>
      )}
      {row.source_po_adj && <StockAdjChip />}
    </div>
  );
}

export default SoSourceChips;
