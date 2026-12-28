
import { transferPendingSentence } from "../vendor/scm/lib/transfer-pending";
import type { CSSProperties } from "react";
import { formatDate } from "../lib/utils";
import { bindingChipOf, type BindingKindValue } from "../lib/bindingKind";
import { chainText, chainsNameNoPoSource, displayChains, DOC_MOBILE_MODULE, type ChainPart, type DisplayChain, type SourceChain } from "../lib/sourceChain";
import type { FlowNav } from "./relationship-map-model";
import { BOUGHT_FOR_NOT_USED, isPlaceChip, placeChipText, placeChipTitle } from "../lib/soLineSource";

const rowStyle: CSSProperties = {
  flexBasis: "100%", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 4,
};
const eyebrowStyle: CSSProperties = {
  fontSize: 9.5, fontWeight: 700, letterSpacing: ".3px", textTransform: "uppercase", color: "var(--hz-c-ink-soft)",
};
const solidChip: CSSProperties = {
  fontFamily: "monospace", fontSize: 11, fontWeight: 700, color: "var(--hz-c-primary-ink)",
  background: "var(--hz-dk-surface-2, #eef3f1)", border: "1px solid var(--hz-dk-border, #d7e2de)", borderRadius: 5, padding: "1px 6px",
};
const mutedChip: CSSProperties = {
  fontFamily: "monospace", fontSize: 11, fontWeight: 700, color: "var(--hz-dk-ink-muted, #5c6357)",
  background: "var(--hz-c-surface-2)", border: "1px solid var(--hz-dk-border, #d9ded4)", borderRadius: 5, padding: "1px 6px",
};
/* Floating identity (Decision, docs/modules/purchase-order.md 2026-08-06: soft
   until DO): a live, recomputed-on-every-view allocation wears a dashed border.
   Mobile twin of the desktop dashed chips — keep in lockstep. */
/* Owner 2026-11-19: the Assigned SO IS MRP's record - a plain chip, no dash and
   no "~" (desktop twin: assignmentTone in DocumentLinesExpansion.tsx). */
const floatingChip: CSSProperties = {
  ...mutedChip, color: "var(--hz-c-ink)",
};

/* Mobile stock pill — the SAME rule as the desktop soLineStockPill
   (components/SoSourceChips.tsx), phone-shell colors: fully shipped →
   DELIVERED; on-hand → READY; partially covered → PARTIAL; else PENDING;
   SERVICE always READY (owner 2026-07-24). Keep the two in lockstep. */
export function soStockPillMobile(l: {
  item_group?: string | null;
  stock_status?: string | null;
  stock_state?: string | null;
  stock_status_effective?: string | null;
  delivered_qty?: number | null;
  remaining_qty?: number | null;
}): { label: string; fg: string; bg: string; bd: string } | null {
  if ((l.item_group ?? "").toUpperCase().includes("SERVICE"))
    return { label: "READY", fg: "var(--hz-dk-primary, #16695f)", bg: "var(--hz-dk-primary-soft, #e1efed)", bd: "var(--hz-dk-primary-line, #b9d8d2)" };
  const shipped = (l.delivered_qty ?? 0) > 0 && (l.remaining_qty ?? null) === 0;
  if (shipped) return { label: "DELIVERED", fg: "var(--hz-dk-ink-muted, #5c6357)", bg: "var(--hz-dk-surface-2, #f4f6f3)", bd: "var(--hz-dk-border, #d9ded4)" };
  const effective = (l.stock_status_effective ?? "").toUpperCase()
    || (l.stock_state === "stock" || (l.stock_status ?? "").toUpperCase() === "READY" ? "READY"
      : (l.stock_status ?? "").toUpperCase() === "PARTIAL" ? "PARTIAL" : "PENDING");
  if (effective === "READY")
    return { label: "READY", fg: "var(--hz-dk-primary, #16695f)", bg: "var(--hz-dk-primary-soft, #e1efed)", bd: "var(--hz-dk-primary-line, #b9d8d2)" };
  if (effective === "PARTIAL")
    return { label: "PARTIAL", fg: "var(--hz-dk-accent, #8a6116)", bg: "rgba(212,151,40,0.12)", bd: "rgba(212,151,40,0.45)" };
  return { label: "PENDING", fg: "var(--hz-dk-ink-muted, #5c6357)", bg: "var(--hz-dk-surface-2, #f4f6f3)", bd: "var(--hz-dk-border, #d9ded4)" };
}

/* Phone twin of components/BindingChip.tsx (owner 2026-12-02): dark "PO" =
   hard binding on its own PO, light "Stock" = soft binding from pooled stock. */
export function BindingChipMobile({ kind, bindingRef }: { kind: BindingKindValue; bindingRef: string | null | undefined }) {
  const chip = bindingChipOf(kind, bindingRef);
  if (!chip) return null;
  const style: CSSProperties = chip.kind === "po"
    ? { background: "var(--hz-c-ink)", color: "var(--hz-c-surface)", border: "1px solid var(--hz-c-ink)" }
    : { background: "var(--hz-c-surface-2)", color: "var(--hz-c-ink-secondary)", border: "1px solid var(--hz-c-border)" };
  return (
    <span
      title={chip.title}
      aria-label={chip.title}
      data-binding-kind={chip.kind}
      style={{ ...style, fontSize: 9, fontWeight: 800, letterSpacing: ".4px", textTransform: "uppercase", borderRadius: 5, padding: "1px 6px" }}
    >
      {chip.label}
    </span>
  );
}

/** Owner 2026-12-15: the line's stock arrived on paper by a transfer nobody acknowledged yet. */
export function TransferPendingNoteMobile({ transferNo }: { transferNo: string | null }) {
  if (!transferNo) return null;
  return (
    <div
      data-testid="transfer-pending-note"
      style={{
        marginTop: 4, padding: "4px 7px", borderRadius: 6,
        background: "rgba(212,151,40,0.10)", border: "1px solid rgba(212,151,40,0.35)",
        color: "var(--hz-dk-accent, #8a6116)", fontSize: 10.5, lineHeight: 1.35, overflowWrap: "anywhere",
      }}
    >
      <span style={{ fontWeight: 800, letterSpacing: ".3px", textTransform: "uppercase" }}>Transfer not received</span>
      {" - "}
      {transferPendingSentence(transferNo)}
    </div>
  );
}

export function NonSellingWarehouseNoteMobile({
  note,
}: {
  note?: { code: string | null; name: string | null; type: string | null; notice: string } | null;
}) {
  if (!note) return null;
  return (
    <div
      style={{
        marginTop: 4, padding: "4px 7px", borderRadius: 6,
        background: "rgba(212,151,40,0.10)", border: "1px solid rgba(212,151,40,0.35)",
        color: "var(--hz-dk-accent, #8a6116)", fontSize: 10.5, lineHeight: 1.35, overflowWrap: "anywhere",
      }}
    >
      <span style={{ fontWeight: 800, letterSpacing: ".3px", textTransform: "uppercase" }}>
        {note.code ?? note.name ?? "Display"}
      </span>
      {" — "}
      {note.notice}
    </div>
  );
}

/* HC-0159, phone twin of the "No Processing Date" note under SoStockPill. */
export function NoProcessingDateNoteMobile({ show }: { show?: boolean }) {
  if (!show) return null;
  return <div style={{ marginTop: 4, color: "var(--hz-dk-accent, #8a6116)", fontSize: 10.5, fontWeight: 800, textTransform: "uppercase" }}>No Processing Date — stock is set aside once the order has one</div>;
}

export function StockAdjChipMobile() {
  return (
    <span
      style={mutedChip}
      title="Stock adjustment — these goods entered stock without a purchase order (free gift / cancel add-back). PO-less by design."
    >
      STOCK ADJ
    </span>
  );
}

/* Phone twin of components/SourceChainChips.tsx (owner 2026-12-02): one chain =
   origin document (PO / adjustment / stock take), its GRN, then "via" the
   transfers / returns. A chip opens its document when the phone has a screen for
   it and this user may open it. Keep in lockstep with the desktop chips. */
function ChainPartMobile({ part, allocated, nav }: { part: ChainPart; allocated: boolean; nav?: FlowNav }) {
  const moduleKey = DOC_MOBILE_MODULE[part.kind];
  const target = moduleKey && part.docId ? { kind: "module" as const, moduleKey, id: part.docId } : null;
  const style: CSSProperties = part.role === "origin"
    ? (allocated ? { ...floatingChip, borderStyle: "dashed" } : solidChip)
    : { ...mutedChip, fontSize: 10.5 };
  const title = allocated && part.role === "origin" ? `${part.title} Allocated to this line, not shipped yet.` : part.title;
  if (target && nav?.can(target)) {
    return (
      <button type="button" style={{ ...style, cursor: "pointer", textDecoration: "underline" }} title={title} data-chain-role={part.role}
        onClick={(e) => { e.stopPropagation(); nav.open(target); }}>
        {part.text}
      </button>
    );
  }
  return <span style={style} title={title} data-chain-role={part.role}>{part.text}</span>;
}

export function SourceChainRowMobile({ chain, showQty, nav }: { chain: DisplayChain; showQty: boolean; nav?: FlowNav }) {
  const via = chain.parts.filter((p) => p.role === "via");
  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 4 }} title={chainText(chain)} data-testid="source-chain">
      {chain.parts.filter((p) => p.role !== "via").map((p) => <ChainPartMobile key={`${p.role}-${p.text}`} part={p} allocated={chain.allocated} nav={nav} />)}
      {via.length > 0 && <span style={{ fontSize: 10.5, color: "var(--hz-c-ink-soft)" }}>via</span>}
      {via.map((p) => <ChainPartMobile key={`via-${p.text}`} part={p} allocated={false} nav={nav} />)}
      {showQty && chain.qty > 0 ? <span style={{ fontSize: 10.5, color: "var(--hz-c-ink-soft)" }}>{`x${chain.qty}`}</span> : null}
    </span>
  );
}

export function SourcePosRowMobile({
  pos,
  adj,
  ready,
  raised,
  label = "Source PO",
  incoming = null,
  showEmpty = false,
  etas,
  chains,
  nav,
  boughtNotUsed = false,
}: {
  pos: string[];
  boughtNotUsed?: boolean;
  adj?: boolean;
  etas?: Record<string, string>;
  /** Owner 2026-12-02: the document chain behind the goods; replaces the bare PO chips and "STOCK ADJ". */
  chains?: SourceChain[];
  nav?: FlowNav;
  ready?: Array<{ po: string | null; qty: number; kind: "po" | "adjustment" | "consignment" | "stock"; warehouse?: string | null; doc?: string | null; label?: string | null }>;
  raised?: string[];
  label?: string;
  incoming?: { po: string; eta: string | null } | null;
  showEmpty?: boolean;
}) {
  const readyPo = (ready ?? []).filter((r) => r.kind === "po" && r.po && !pos.includes(r.po));
  const raisedPo = (raised ?? []).filter((n) => n && !pos.includes(n) && !readyPo.some((r) => r.po === n));
  const readyDoc = (ready ?? []).filter((r) => r.kind === "adjustment" && r.doc);
  const readyPlace = (ready ?? []).filter(isPlaceChip);
  const boundRowKeepsOwnPoChips = etas !== undefined;
  const chainRows = (chains?.length ?? 0) > 0 ? displayChains(boundRowKeepsOwnPoChips ? [] : pos, chains) : [];
  const posChips = boundRowKeepsOwnPoChips || chainRows.length === 0 ? pos : [];
  const anyAdj = (Boolean(adj) && !chainsNameNoPoSource(chains)) || (ready ?? []).some((r) => r.kind === "adjustment" && !r.doc);
  if (pos.length === 0 && chainRows.length === 0 && readyPo.length === 0 && readyDoc.length === 0 && readyPlace.length === 0 && raisedPo.length === 0 && !anyAdj && !incoming) {
    if (!showEmpty) return null;
    return (
      <div style={rowStyle}>
        <span style={eyebrowStyle}>{label}</span>
        <span style={{ fontSize: 11, color: "var(--hz-c-ink-soft)" }}>—</span>
      </div>
    );
  }
  const chipCount = pos.length + readyPo.length;
  return (
    <div style={rowStyle}>
      <span style={eyebrowStyle}>{label}</span>
      {readyPlace.map((r) => (
        <span key={`p-${r.kind}-${r.doc ?? r.warehouse ?? ""}`} data-testid="so-source-place" style={floatingChip} title={placeChipTitle(r)}>
          {placeChipText(r)}
          {r.qty > 1 ? ` x${r.qty}` : ""}
        </span>
      ))}
      {posChips.map((po) => boughtNotUsed ? (
        <span key={`s-${po}`} data-testid="so-source-bought-not-used" style={mutedChip} title="This order's purchase order for the line. The line is READY from other goods, so this PO does not supply it.">
          {po}
          <span style={{ fontWeight: 400 }}>{` · ${BOUGHT_FOR_NOT_USED}`}</span>
        </span>
      ) : (
        <span key={`s-${po}`} style={solidChip} title="The shipped goods physically came from this purchase order's batch.">
          {po}
          {etas?.[po] ? ` · ETA ${etas[po]}` : ""}
        </span>
      ))}
      {chainRows.map((d) => <SourceChainRowMobile key={d.key} chain={d} showQty={chainRows.length > 1} nav={nav} />)}
      {readyPo.map((r) => (
        <span
          key={`r-${r.po}`}
          style={floatingChip}
          title="READY — a live FIFO projection of the batch the delivery would consume, recomputed on every view; the Delivery Order decides the actual batch."
        >
          {r.po}
          {(chipCount > 1 || r.qty > 1) ? ` x${r.qty}` : ""}
        </span>
      ))}
      {raisedPo.map((n) => (
        <span
          key={`raised-${n}`}
          style={mutedChip}
          title={`Raised PO ${n} — this order's lines were converted into this purchase order. Procurement provenance: the goods have not been drawn from stock yet, so it is not (yet) a goods source.`}
        >
          {n}
        </span>
      ))}
      {readyDoc.map((r) => (
        <span
          key={`d-${r.label ?? ""}-${r.doc}`}
          style={floatingChip}
          title={`READY — stock that entered with no purchase order, on ${r.doc}${r.label ? ` (batch ${r.label})` : ""}. A live FIFO projection; the Delivery Order decides the actual batch.`}
        >
          {r.label ?? r.doc}
          {r.label ? <span style={{ fontWeight: 400, opacity: 0.75 }}>{` · ${r.doc}`}</span> : null}
          {(chipCount > 1 || r.qty > 1) ? ` x${r.qty}` : ""}
        </span>
      ))}
      {anyAdj && <StockAdjChipMobile />}
      {incoming && (
        <span
          className="money"
          style={{ ...floatingChip, fontSize: 10.5 }}
          title="Incoming — live MRP coverage for the un-arrived remainder, recomputed on every view; it moves as demand moves."
        >
          {incoming.po}
          {incoming.eta ? ` · ETA ${incoming.eta}` : ""}
        </span>
      )}
    </div>
  );
}

/* DO lines only: the committed batch — the hard-from-DO anchor (Decision,
   docs/modules/purchase-order.md 2026-08-06: "soft until DO, hard from DO").
   `delivery_order_items.committed_po_batch_no` (mig 0230) stores which incoming
   PO batch a ship-before-arrival line committed to at DO creation. Solid chip
   (anchored — a recorded fact, never a floating guess); absent → render
   NOTHING, most lines never commit and a dash would read as missing data.
   Desktop twin: CommittedBatchCell in components/DocumentLinesExpansion.tsx —
   keep the two in lockstep. Display-only; the write path is ship-commitment.ts. */
export function CommittedBatchRowMobile({ poNo }: { poNo?: string | null }) {
  if (!poNo) return null;
  return (
    <div style={rowStyle}>
      <span style={eyebrowStyle}>Committed PO</span>
      <span
        style={solidChip}
        title={`This line was tied to incoming purchase order ${poNo} when the Delivery Order was made. A purchase order cancelled or made later does not change it.`}
      >
        {poNo}
      </span>
    </div>
  );
}

/* DO lines only (mig 20260907T2340): AutoCount shipped an item code the named
   sales order does not carry — the warehouse substituted the product at
   dispatch. Amber, and it says WHY rather than only flagging: the row carries no
   so_item_id on purpose (which ordered line it replaces is a human decision), so
   the order's outstanding quantity has deliberately NOT moved. Desktop twin: the
   Badge on DeliveryOrderDetailV2's Item cell — one rule, two surfaces.
   docs/modules/delivery-order.md, docs/bugs/0674-*. */
const substitutedChip: CSSProperties = {
  fontSize: 10, fontWeight: 700, color: "var(--hz-dk-warning-text, #8a5a00)",
  background: "var(--hz-dk-warning-bg, #fff4d6)", border: "1px solid var(--hz-dk-warning-line, #f0d79a)", borderRadius: 5, padding: "1px 6px",
};
export function SubstitutedRowMobile({ on }: { on?: boolean }) {
  if (!on) return null;
  return (
    <div style={rowStyle}>
      <span
        style={substitutedChip}
        title="Substituted at dispatch — AutoCount delivered an item code this delivery's sales order does not carry. The code and description are copied from AutoCount verbatim. The line is deliberately not linked to a sales-order line, so the order's outstanding quantity is unchanged until someone decides which ordered item this replaces."
      >
        Substituted at dispatch — not on the SO
      </span>
    </div>
  );
}

/* Purchase docs (PO / GRN / PI): the DO(s) that shipped this line's goods.
   Multi-DO lines ALWAYS show each qty — a 1+1 batch split must not read as one
   unit shipped twice (owner 2026-08-01); a single chip shows qty only past 1. */
export function DeliveredRowMobile({ dos }: { dos: Array<{ doNo: string; qty: number }> }) {
  if (dos.length === 0) return null;
  return (
    <div style={rowStyle}>
      <span style={eyebrowStyle}>Delivered</span>
      {dos.map((d) => (
        <span key={d.doNo} style={solidChip} title="A Delivery Order that shipped this line's goods">
          {d.doNo}
          {(dos.length > 1 || d.qty > 1) ? ` x${d.qty}` : ""}
        </span>
      ))}
    </div>
  );
}

/* "STOCK" — a purchase-doc line with NO assignment is surplus stock, not
   missing data (owner 2026-08-02). Mobile twin of the desktop StockTag; MRP
   float-assigns automatically when matching demand appears. */
export function StockTagMobile() {
  return (
    <span
      style={{ ...mutedChip, border: "1px dashed var(--hz-dk-border, #d9ded4)", textTransform: "uppercase", letterSpacing: ".4px", fontSize: 10 }}
      title="Stock replenishment — no open Sales Order demand is assigned to this line. MRP will float-assign it automatically when matching demand appears."
    >
      STOCK
    </span>
  );
}

/* Purchase docs (PO / GRN / PI): the PAIRED per-SO rows (owner 2026-08-02,
   replacing three unaligned stacks): one row per assigned SO =
   [SO chip | delivery date | delivered-DO chips xqty for THAT SO | status].
   An unshipped SO with a future date reads PENDING, never blank; a delivered
   DO whose SO is not among the assignments still renders (extra row). Empty
   both sides → the STOCK tag. Desktop twin: PairedSoCell in
   components/DocumentLinesExpansion.tsx — keep the two in lockstep, including
   the three chip identities (anchored solid / provenance muted / floating
   dashed + "~") from the soft-until-DO Decision. */
export function PairedSoRowsMobile({
  assigned,
  delivered,
  sourceLinked,
  provenance,
}: {
  assigned: Array<{ soDocNo: string; deliveryDate?: string | null; locked?: boolean; source?: string; bindingKind?: "po" | "stock" | null }>;
  delivered: Array<{ doNo: string; qty: number; soDocNo?: string | null }>;
  sourceLinked?: boolean;
  provenance?: Array<{ soDocNo: string; deliveryDate?: string | null }>;
  }) {
  const rows: Array<{ soDocNo: string; deliveryDate: string | null; floating: boolean; chip: CSSProperties; title: string; dos: Array<{ doNo: string; qty: number }>; bindingKind?: "po" | "stock" | null }> = [];
  for (const a of assigned) {
    const floating = a.locked === false || a.source === "mrp";
    const anchored = !floating && (a.source === "delivered" || a.source === "reserved");
    rows.push({
      soDocNo: a.soDocNo,
      deliveryDate: a.deliveryDate ?? null,
      bindingKind: a.bindingKind ?? null,
      floating,
      chip: floating ? floatingChip : anchored ? solidChip : mutedChip,
      title: floating
        ? "Assigned by MRP now - it moves if MRP gives the goods to another order. The SO it was raised for is the SO Doc No."
        : anchored
          ? a.source === "reserved"
            ? "Stock held for this Sales Order - the purchase order's goods are on the shelf, reserved for it"
            : "Delivered — this line's goods shipped against this Sales Order (anchored history)"
          : sourceLinked === false
            ? "This Sales Order is an MRP allocation — no stored link on the purchase order line"
            : `Bought for ${a.soDocNo} — procurement provenance, not the live assignment.`,
      dos: [],
    });
  }
  for (const d of delivered) {
    const hit = rows.find((r) => r.soDocNo === (d.soDocNo ?? ""));
    if (hit) hit.dos.push({ doNo: d.doNo, qty: d.qty });
    else {
      let orphan = rows.find((r) => r.soDocNo === (d.soDocNo || "—") && r.title.startsWith("This Delivery"));
      if (!orphan) {
        orphan = {
          soDocNo: d.soDocNo || "—", deliveryDate: null, floating: false, chip: solidChip,
          title: "This Delivery Order's Sales Order is not among this line's assignments — shown so the shipment stays visible.",
          dos: [],
        };
        rows.push(orphan);
      }
      orphan.dos.push({ doNo: d.doNo, qty: d.qty });
    }
  }
  const shownSos = new Set(rows.map((r) => r.soDocNo));
  /* Owner 2026-11-19: beside MRP's order a raised-for chip read as two orders; it
     shows only when nothing else is assigned (desktop twin: provenanceExtras). */
  const provExtra = shownSos.size > 0 ? [] : (provenance ?? []).filter((p) => p.soDocNo && !shownSos.has(p.soDocNo));
  if (rows.length === 0 && provExtra.length === 0) {
    return (
      <div style={rowStyle}>
        <span style={eyebrowStyle}>Assigned SO</span>
        <StockTagMobile />
      </div>
    );
  }
  return (
    <div style={{ flexBasis: "100%", display: "flex", flexDirection: "column", gap: 4, marginTop: 4 }}>
      {rows.map((r) => {
        const shipped = r.dos.length > 0;
        return (
          <div key={r.soDocNo} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <span title={r.title} style={r.chip}>
              {r.soDocNo}
            </span>
            <BindingChipMobile kind={r.bindingKind} bindingRef={null} />
            <span className="money" style={{ fontSize: 10.5, color: "var(--hz-c-ink-soft)", fontWeight: 600 }}>
              {r.deliveryDate ? formatDate(r.deliveryDate) : "—"}
            </span>
            {r.dos.map((d) => (
              <span key={d.doNo} style={solidChip} title="The Delivery Order that shipped this line's goods for this Sales Order">
                {d.doNo}
                {(r.dos.length > 1 || d.qty > 1) ? ` x${d.qty}` : ""}
              </span>
            ))}
            <span
              style={{
                fontSize: 9, fontWeight: 800, letterSpacing: ".4px", padding: "2px 8px", borderRadius: 20,
                color: shipped ? "var(--hz-c-primary)" : "var(--hz-dk-ink-muted, #5c6357)",
                background: shipped ? "var(--hz-c-primary-soft)" : "var(--hz-c-surface-2)",
              }}
              title={shipped
                ? "Delivered — at least one Delivery Order has shipped this line's goods for this Sales Order"
                : "Pending — assigned, nothing shipped for this Sales Order yet (delivery date shown)"}
            >
              {shipped ? "DELIVERED" : "PENDING"}
            </span>
          </div>
        );
      })}
      {provExtra.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          {provExtra.map((p) => (
            <span key={`prov-${p.soDocNo}`} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span
                style={mutedChip}
                title={`Bought for ${p.soDocNo} — procurement provenance, not the live assignment.`}
              >
                {p.soDocNo}
              </span>
              <span className="money" style={{ fontSize: 10.5, color: "var(--hz-c-ink-soft)", fontWeight: 600 }}>
                {p.deliveryDate ? formatDate(p.deliveryDate) : "—"}
              </span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
