
import { useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Share2, X as XIcon } from "lucide-react";
import { cn } from "../../lib/utils";
import { useEscapeLayer } from "../../lib/escapeStack";
import { StockPathSection } from "./StockPathSection";
import type { StockPathRow } from "../../vendor/scm/lib/stock-path-view";
import { useDocumentFlow, type FlowNode, type FlowNodeType } from "../../vendor/scm/lib/flow-queries";
import { DocumentFlowModal } from "../../vendor/scm/components/DocumentFlowModal";
import { EDGE_COLOR, FLOATING_COLOR, FLOW_LEGEND, PROVENANCE_COLOR, nodeFacts } from "../../vendor/scm/components/FlowGraph";
import { FLOW_ANCHOR_BG, FLOW_ANCHOR_BORDER, FLOW_PENDING_BG, FLOW_PENDING_BORDER, chainFlowType, flowCardTone } from "../../vendor/scm/lib/flow-card-tone";

export type ChainNodeState = "done" | "current" | "pending";

export type ChainNode = {
  type: string;
  doc: string;
  meta: string;
  state: ChainNodeState;
  href?: string;
  actionable?: boolean;
  float?: boolean;
  aside?: boolean;
};

// How the SO↔PO hop on this chain is paired (the horizontal pairing the
// "soft until DO, hard from DO" model distinguishes from vertical execution):
//   provenance — a STORED raise-link (so_item_id / "From SOs:" note). Muted
//                solid: why we bought, not an execution binding.
//   floating   — the live MRP pairing, recomputed per open ("会跳动").
//                Dashed + pulsing.
// Omitted → the legacy neutral connectors (the sales-side DO/SI/DR maps).
export type PairingKind = "provenance" | "floating";

export type AmendmentChip = {
  id: string;
  label: string;
  status: string | null;
};

function humaniseAmendmentStatus(status: string): string {
  const s = status.trim();
  if (!s) return s;
  const spaced = s.replace(/_/g, " ").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}


const PENDING_LINE = "var(--hz-dk-border-strong, #cbd5e1)";

/** The flow node a compact-window slot shows: the anchor for the current slot, else the one node of the slot's type whose number the slot names. */
export function chainSlotNode(n: ChainNode, flowNodes: readonly FlowNode[]): FlowNode | null {
  const t = chainFlowType(n.type);
  if (!t) return null;
  const ofType = flowNodes.filter((f) => f.type === t);
  if (n.state === "current") return ofType.find((f) => f.isAnchor) ?? null;
  const named = ofType.filter((f) => f.label === n.doc);
  return named.length === 1 ? named[0]! : null;
}

export function ModalOverlay({
  open,
  onClose,
  title,
  icon,
  size = "sm",
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  icon?: ReactNode;
  size?: "sm" | "lg";
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEscapeLayer(onClose, open);
  return createPortal(
    <>
      <div
        onClick={onClose}
        aria-hidden
        className={cn(
          "fixed inset-0 z-[100] bg-ink/45 backdrop-blur-[1px] transition-opacity duration-200",
          open ? "opacity-100" : "pointer-events-none opacity-0"
        )}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        aria-hidden={!open}
        className={cn(
          "fixed left-1/2 top-[8vh] z-[101] flex max-h-[84vh] w-[calc(100%-32px)] -translate-x-1/2 flex-col overflow-hidden rounded-2xl bg-surface shadow-slab transition-all duration-200",
          size === "lg" ? "max-w-[760px]" : "max-w-[480px]",
          open ? "scale-100 opacity-100" : "pointer-events-none scale-[.97] opacity-0"
        )}
      >
        <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border-subtle px-5">
          <div className="flex items-center gap-2.5">
            {icon && <span className="text-accent-ink">{icon}</span>}
            <span className="text-[15px] font-bold text-ink">{title}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-ink-muted hover:text-ink"
            aria-label="Close"
          >
            <XIcon size={18} />
          </button>
        </div>
        <div className="thin-scroll flex-1 overflow-y-auto p-5">{children}</div>
        {footer && (
          <div className="flex shrink-0 items-center gap-2 border-t border-border-subtle bg-surface-2 px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </>,
    document.body
  );
}

// ─── Multi-document chooser ────────────────────────────────────────────────
//
// One slot on the chain can stand for SEVERAL real documents — an order
// purchased on two POs, received on two GRNs, billed on two invoices. Those
// used to open a notice that merely NAMED the doc numbers and told the operator
// to go find them in a list ("This order is purchased on 2990-PO-2606-017,
// 2990-PO-2606-016. Open Purchase Orders to view them."). The map's whole job is
// to be the way in, and the list it pointed at cannot even search by the source
// doc no, so the operator was left copying numbers by hand (Nico, 2026-08-03:
// "我要可以直接点开，不要只是给我单号").
//
// Every document named is now a row you click straight through to.

export type DocChoice = {
  id: string;
  label: string;
  sub?: string | null;
  to: string;
};

export type DocChoicePrompt = {
  title: string;
  intro: string;
  docs: DocChoice[];
};

export function DocumentChoiceDialog({
  prompt,
  onClose,
  onPick,
}: {
  prompt: DocChoicePrompt | null;
  onClose: () => void;
  onPick: (doc: DocChoice) => void;
}) {
  if (!prompt) return null;
  return (
    <ModalOverlay open onClose={onClose} title={prompt.title} icon={<Share2 size={16} />}>
      <div className="mb-3 text-[12.5px] leading-relaxed text-ink-secondary">
        {prompt.intro}
      </div>
      <div className="flex flex-col gap-2">
        {prompt.docs.map((d) => (
          <button
            key={d.id}
            type="button"
            onClick={() => onPick(d)}
            className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-surface-2 px-3.5 py-2.5 text-left transition-all hover:-translate-y-px hover:border-primary/40 hover:shadow-slab"
          >
            <span className="min-w-0">
              <span className="block truncate font-mono text-[13px] font-bold text-primary-ink">
                {d.label}
              </span>
              {d.sub && (
                <span className="mt-0.5 block truncate text-[11px] text-ink-muted">{d.sub}</span>
              )}
            </span>
            <span aria-hidden className="shrink-0 text-[13px] text-ink-muted">
              &rsaquo;
            </span>
          </button>
        ))}
      </div>
    </ModalOverlay>
  );
}

function ChipRow({
  heading,
  kind,
  chips,
  onChipClick,
}: {
  heading: string;
  kind: string;
  chips: AmendmentChip[];
  onChipClick?: (c: AmendmentChip) => void;
}) {
  return (
    <div className="mt-3 rounded-xl border border-border-subtle bg-surface-2 px-3 py-2.5">
      <div className="mb-1.5 flex items-center gap-1.5 font-mono text-[9px] font-semibold uppercase tracking-brand text-ink-muted">
        <Share2 size={11} />
        {heading}
      </div>
      <div className="flex flex-wrap gap-2">
        {chips.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => onChipClick?.(a)}
            disabled={!onChipClick}
            className={cn(
              "rounded-lg border border-accent/30 bg-accent-soft px-3 py-2 text-left transition-all",
              onChipClick
                ? "cursor-pointer hover:-translate-y-px hover:shadow-slab"
                : "cursor-default"
            )}
          >
            <div className="font-mono text-[9px] font-bold uppercase tracking-brand text-accent-ink">
              {kind}
            </div>
            <div className="mt-1 truncate font-mono text-[12.5px] font-bold text-accent-ink">
              {a.label}
            </div>
            {a.status && (
              <div className="mt-0.5 truncate text-[10.5px] text-accent-ink/80">
                {humaniseAmendmentStatus(a.status)}
              </div>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}


export function DocumentRelationshipMapModal({
  open,
  onClose,
  nodes,
  onNodeClick,
  amendments,
  onAmendmentClick,
  rowLabels,
  amendmentsLabel,
  returns,
  onReturnClick,
  pairing,
  stockPaths,
  fullMap,
}: {
  open: boolean;
  onClose: () => void;
  nodes: ChainNode[];
  onNodeClick?: (node: ChainNode) => void;
  amendments?: AmendmentChip[];
  onAmendmentClick?: (a: AmendmentChip) => void;
  rowLabels?: { primary: string; secondary: string };
  amendmentsLabel?: string;
  returns?: AmendmentChip[];
  onReturnClick?: (r: AmendmentChip) => void;
  pairing?: { kind: PairingKind } | null;
  stockPaths?: StockPathRow[];
  fullMap?: { type: FlowNodeType; id: string } | null;
}) {
  const [fullOpen, setFullOpen] = useState(false);
  const flow = useDocumentFlow(open && fullMap ? fullMap.type : null, open && fullMap ? fullMap.id : null);
  const flowNodes = useMemo(() => flow.data?.nodes ?? [], [flow.data]);
  // Canvas layout — fixed pixel positions so the graph reads at any modal
  // width. Two shapes:
  //   5 nodes (DO / SI / DR pages, the original Nick 2026-07-08 chain):
  //     top row nodes 0..2, bottom row 3..4 branching down from the DO.
  //   7 nodes (SO pages) — the owner's two chains, verbatim (2026-07-23):
  //     sales    : Sales Order → Delivery Order → Sales Invoice   (top row)
  //     purchase : Sales Order → Purchase Order → GRN → Purchase Invoice
  //   Both start at the SALES ORDER, so the purchase row hangs off it.
  const row1Top = 40;
  const row2Top = 190;
  const x0 = 12;
  const xStep = 176;
  const slotNodes = nodes.filter((n) => !n.aside);
  const asideNodes = nodes.filter((n) => n.aside);
  const twoChain = slotNodes.length >= 7;
  const oneRow = slotNodes.length <= 3;
  const positions = twoChain
    ? [
        { left: x0 + xStep * 0, top: row1Top },
        { left: x0 + xStep * 1, top: row1Top },
        { left: x0 + xStep * 2, top: row1Top },
        { left: x0 + xStep * 3, top: row1Top },
        { left: x0 + xStep * 1, top: row2Top },
        { left: x0 + xStep * 2, top: row2Top },
        { left: x0 + xStep * 3, top: row2Top },
      ]
    : [
        { left: x0 + xStep * 0, top: row1Top },
        { left: x0 + xStep * 1, top: row1Top },
        { left: x0 + xStep * 2, top: row1Top },
        { left: x0 + xStep * 2, top: row2Top },
        { left: x0 + xStep * 3, top: row2Top },
      ];

  const canvasW = Math.max(...positions.map((p) => p.left)) + 148 + x0;
  const pairingKind = pairing?.kind ?? null;
  const floatingPairing = pairingKind === "floating";
  const pairingTitle = floatingPairing
    ? "Live MRP pairing — recomputed on every view; may change"
    : "Bought for — procurement provenance";
  const pairingStroke = floatingPairing ? FLOATING_COLOR : PROVENANCE_COLOR;
  const pairingDash = floatingPairing ? "6 5" : undefined;
  const across = (a: number, b: number, top: number, pairingHop = false) =>
    ({ a, b, x1: positions[a]!.left + 150, y1: top, x2: positions[b]!.left, y2: top, pairing: pairingHop });
  const down = (a: number, b: number, pairingHop: boolean) =>
    ({ a, b, x1: positions[a]!.left + 74, y1: row1Top + 88, x2: positions[b]!.left + 74, y2: row2Top, pairing: pairingHop });
  const hops = twoChain
    ? [across(0, 1, row1Top + 42), across(1, 2, row1Top + 42), across(2, 3, row1Top + 42), down(1, 4, true), across(4, 5, row2Top + 40), across(5, 6, row2Top + 40)]
    : oneRow
      ? [across(0, 1, row1Top + 42, true), across(1, 2, row1Top + 42)]
      : [across(0, 1, row1Top + 42, true), across(1, 2, row1Top + 42), down(2, 3, false), across(3, 4, row2Top + 40)];

  const nodeCard = (n: ChainNode, opts: { left: number; top: number }) => {
    const cur = n.state === "current";
    const done = n.state === "done";
    const actionable = n.actionable ?? done;
    const linked = !!onNodeClick && !cur && actionable;
    const flowType = chainFlowType(n.type);
    const tone = flowCardTone(flowType, cur ? "anchor" : done ? "linked" : "pending");
    const slotNode = chainSlotNode(n, flowNodes);
    const facts = slotNode ? nodeFacts(slotNode) : "";
    return (
      <button
        key={n.type}
        type="button"
        data-testid="chain-card"
        data-flow-type={flowType ?? ""}
        onClick={() => onNodeClick?.(n)}
        disabled={!linked && n.state !== "current"}
        title={n.float ? "Live MRP pairing — recomputed on every view; may change" : undefined}
        style={{
          position: "absolute", left: opts.left, top: opts.top, width: 148,
          background: tone.background,
          border: n.float && !cur ? `1.5px dashed ${FLOATING_COLOR}` : tone.border,
        }}
        className={cn(
          "rounded-xl px-3 py-2 text-left transition-all",
          linked
            ? "cursor-pointer hover:-translate-y-px hover:shadow-slab"
            : "cursor-default"
        )}
      >
        <div
          data-testid="chain-card-title"
          className="truncate text-[10px] font-semibold uppercase tracking-[0.04em]"
          style={{ color: tone.accent }}
        >
          {n.type}
        </div>
        <div className="mt-1 truncate text-[12.5px] font-semibold text-ink" title={n.doc}>
          {n.doc}
          {n.float && <span className="font-normal text-ink-muted">{" ~"}</span>}
        </div>
        <div
          data-testid="chain-card-facts"
          className="mt-0.5 line-clamp-2 text-[10.5px] leading-[13px] text-ink-muted [overflow-wrap:anywhere]"
          title={facts || n.meta}
        >
          {facts || n.meta}
        </div>
      </button>
    );
  };

  return (
    <>
    {fullMap && fullOpen && (
      <DocumentFlowModal type={fullMap.type} id={fullMap.id} open onClose={() => setFullOpen(false)} />
    )}
    <ModalOverlay
      open={open}
      onClose={onClose}
      title="Relationship map"
      icon={<Share2 size={16} />}
      size="lg"
    >
      <div className="mb-3 text-[12.5px] leading-relaxed text-ink-secondary">
        How this document links to its source documents and the documents
        generated downstream.
      </div>
      <div
        data-testid="chain-canvas"
        className="relative h-[320px] overflow-x-auto overflow-y-hidden rounded-xl border border-border-subtle"
        style={{
          backgroundAttachment: "local",
          backgroundImage:
            "radial-gradient(rgba(180, 185, 175, .45) 1px, transparent 1px)",
          backgroundSize: "16px 16px",
          backgroundColor: "var(--hz-dk-bg, #fbfcfa)",
        }}
      >
        <span className="absolute left-3 top-2 font-mono text-[9px] font-semibold uppercase tracking-brand text-ink-muted">
          {rowLabels?.primary ?? (twoChain ? "Sales chain" : "Upstream")}
        </span>
        {!oneRow && (
          <span
            className="absolute font-mono text-[9px] font-semibold uppercase tracking-brand text-ink-muted"
            style={{ left: x0 + 2, top: row2Top + 34 }}
          >
            {rowLabels?.secondary ?? (twoChain ? "Purchase chain" : "Generated after delivery")}
          </span>
        )}

        <svg
          width={canvasW}
          height="100%"
          className="pointer-events-none absolute left-0 top-0"
          style={{ minWidth: "100%" }}
        >
          {hops.filter((h) => h.b < slotNodes.length).map((h) => {
            const a = slotNodes[h.a];
            const b = slotNodes[h.b];
            const isPairing = h.pairing && !!pairingKind;
            const executed = a.state !== "pending" && b.state !== "pending";
            const stroke = isPairing ? pairingStroke : executed ? EDGE_COLOR.full : PENDING_LINE;
            const dash = isPairing ? pairingDash : executed ? undefined : "4 4";
            const marker = isPairing ? (floatingPairing ? "url(#arrowF)" : "url(#arrowM)") : executed ? "url(#arrowP)" : "url(#arrowM)";
            return (
              <line
                key={`${h.a}-${h.b}`}
                data-testid="chain-hop"
                data-hop={`${h.a}-${h.b}`}
                x1={h.x1}
                y1={h.y1}
                x2={h.x2}
                y2={h.y2}
                stroke={stroke}
                strokeWidth="2"
                strokeDasharray={dash}
                className={isPairing && floatingPairing ? "animate-pulse" : undefined}
                markerEnd={marker}
                style={isPairing ? { pointerEvents: "stroke" } : undefined}
              >
                {isPairing && <title>{pairingTitle}</title>}
              </line>
            );
          })}
          <defs>
            <marker
              id="arrowP"
              markerWidth="7"
              markerHeight="7"
              refX="6"
              refY="3.5"
              orient="auto"
              markerUnits="strokeWidth"
            >
              <path d="M0,0 L7,3.5 L0,7 z" fill={EDGE_COLOR.full} />
            </marker>
            <marker
              id="arrowM"
              markerWidth="7"
              markerHeight="7"
              refX="6"
              refY="3.5"
              orient="auto"
              markerUnits="strokeWidth"
            >
              <path d="M0,0 L7,3.5 L0,7 z" fill={PENDING_LINE} />
            </marker>
            <marker
              id="arrowF"
              markerWidth="7"
              markerHeight="7"
              refX="6"
              refY="3.5"
              orient="auto"
              markerUnits="strokeWidth"
            >
              <path d="M0,0 L7,3.5 L0,7 z" fill={FLOATING_COLOR} />
            </marker>
          </defs>
        </svg>

        {slotNodes.slice(0, positions.length).map((n, i) => nodeCard(n, positions[i]!))}
      </div>

      {asideNodes.map((n) => (
        <div key={`${n.type}-${n.doc}`} data-testid="chain-aside" className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-border-subtle bg-surface-2 px-3 py-2.5">
          <span className="min-w-0 text-[12px] text-ink-secondary">
            <span className="text-[10px] font-semibold uppercase tracking-[0.04em]" style={{ color: flowCardTone(chainFlowType(n.type), "linked").accent }}>{n.type}</span>{" "}
            <b className="font-semibold text-ink [overflow-wrap:anywhere]">{n.doc}</b>
          </span>
          <button
            type="button"
            onClick={() => onNodeClick?.(n)}
            disabled={!onNodeClick}
            className="shrink-0 rounded-full border border-border-strong bg-surface px-3 py-1 text-[12px] font-semibold text-ink hover:bg-surface-2"
          >
            {n.meta}
          </button>
        </div>
      ))}

      {stockPaths && stockPaths.length > 0 && <StockPathSection rows={stockPaths} onNavigate={onClose} />}

      {fullMap && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-border-subtle bg-surface-2 px-3 py-2.5">
          <span className="text-[12px] text-ink-secondary">Every linked document: all orders, deliveries, receipts, invoices, returns and stock moves.</span>
          <button
            type="button"
            data-testid="open-full-map"
            onClick={() => { setFullOpen(true); onClose(); }}
            className="shrink-0 rounded-full border border-border-strong bg-surface px-3 py-1 text-[12px] font-semibold text-ink hover:bg-surface-2"
          >
            Open full map
          </button>
        </div>
      )}

      {amendments && amendments.length > 0 && (
        <ChipRow
          heading={amendmentsLabel ?? "Amendments off the Sales Order"}
          kind="Amendment"
          chips={amendments}
          onChipClick={onAmendmentClick}
        />
      )}

      {returns && returns.length > 0 && (
        <ChipRow
          heading="Returned off the Delivery Order"
          kind="Delivery Return"
          chips={returns}
          onChipClick={onReturnClick}
        />
      )}

      <div data-testid="chain-legend" className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-4 rounded-sm" style={{ background: FLOW_ANCHOR_BG, border: FLOW_ANCHOR_BORDER }} /> This document
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-4 rounded-sm" style={{ background: FLOW_PENDING_BG, border: FLOW_PENDING_BORDER }} /> Not created yet
        </span>
        {FLOW_LEGEND.filter((l) => l.key === "full" || l.key === pairingKind).map((l) => (
          <span key={l.key} className="inline-flex items-center gap-1.5" title={l.key === pairingKind ? pairingTitle : undefined}>
            <span className="inline-block h-0 w-5" style={{ borderTop: `2px ${l.dashed ? "dashed" : "solid"} ${l.color}` }} />
            {l.label}
          </span>
        ))}
      </div>
    </ModalOverlay>
    </>
  );
}
