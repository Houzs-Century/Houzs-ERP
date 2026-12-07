// MobileRelationshipMap — the PHONE surface of the living Relationship Map
// (desktop: vendor DocumentFlowModal + scm-v2 DocumentRelationshipMapModal,
// PR #1676). One product, two presentations: instead of the desktop's SVG
// stage-column canvas, the phone renders the SAME graph as a stacked chain
// list — sales chain and procurement chain as stage-ordered card groups with
// solid connectors, and the SO ▸ PO hop as explicit pairing rows carrying the
// three identities (solid = executed chain, muted "Bought for" = provenance,
// dashed + "~" = floating live MRP pairing).
//
// ZERO added backend load (owner constraint "它可能会 API 爆炸", same rule the
// desktop feature shipped under): it reads the SAME useDocumentFlow query the
// desktop modal reads (staleTime 30s) and, for purchase anchors, the SAME
// usePoSoCoverage query key the mobile document detail ALREADY fetched for its
// Assigned-SO chips — so the coverage read is a react-query cache hit, the
// floating overlay is assembled client-side by the pinned buildFloatingOverlay,
// and no polling, no new endpoint, no extra call class exists. An SO anchor
// deliberately fetches NO coverage: coverage is purchase-doc-keyed, and an
// SO-keyed read would be new backend load (same deliberate gap as the desktop
// SO map — the SO detail already shows the same engine's answer per line).
//
// Chip dress mirrors ./source-chips.tsx (solidChip / mutedChip / floatingChip)
// — keep the two in lockstep.

import { useMemo, useState } from "react";
import {
  useDocumentFlow,
  usePoSoCoverage,
  type FlowNodeType,
} from "../vendor/scm/lib/flow-queries";
import { statusLabel, humaniseStatusKey, type StatusDocType } from "../../../shared/src/vendor/scm/lib/status-pill";
import {
  buildMobileMapModel,
  CHAIN_LEGEND,
  FLOATING_LEGEND,
  FLOATING_TITLE,
  PROVENANCE_LEGEND,
  PROVENANCE_TITLE,
  type FlowNav,
  type MobileMapCard,
  flowDocNav,
} from "./relationship-map-model";
import { FLOW_GROUP_OVER, layoutFlowGraph } from "../vendor/scm/lib/flow-graph-layout";
import { FlowGraphList } from "../vendor/scm/components/FlowGraph";
import type { FlowNode } from "../vendor/scm/lib/flow-queries";
import { stockPathRows, type StockPathRow } from "../vendor/scm/lib/stock-path-view";
import "./mobile.css";

/* Raw db statuses read as 白話文 — same routing as the desktop modal's
   flowStatusLabel (statusLabel for the 8 canonical types, humanised fallback
   for payment/consignment). */
const STATUS_DOC_TYPE: Partial<Record<FlowNodeType, StatusDocType>> = {
  so: "so", do: "do", si: "si", po: "po", grn: "grn", pi: "pi", dr: "dr", pr: "pr",
};
const cardStatus = (c: MobileMapCard): string => {
  const docType = STATUS_DOC_TYPE[c.type];
  return docType ? statusLabel(docType, c.status) : humaniseStatusKey(c.status);
};

const chipBase: React.CSSProperties = {
  fontFamily: "monospace", fontSize: 11, fontWeight: 700, color: "var(--hz-c-primary-ink)",
  background: "var(--hz-dk-surface-2, #eef3f1)", border: "1px solid #d7e2de", borderRadius: 5, padding: "1px 6px",
};
const mutedChip: React.CSSProperties = {
  ...chipBase, color: "#5c6357", background: "var(--hz-c-surface-2)", border: "1px solid #d9ded4",
};
const floatingChip: React.CSSProperties = {
  ...mutedChip, background: "transparent", border: "1px dashed #b6c6c0",
};
const goodsChip: React.CSSProperties = {
  ...mutedChip, color: "var(--hz-c-ink)", border: "1px solid #0d9488",
};

const eyebrowStyle: React.CSSProperties = {
  fontSize: 10, fontWeight: 700, letterSpacing: ".13em", textTransform: "uppercase",
  color: "var(--hz-c-accent)", margin: "2px 2px 8px",
};

function MapCard({ card, nav, onClose }: { card: MobileMapCard; nav?: FlowNav; onClose: () => void }) {
  const target = card.nav && nav && nav.can(card.nav) ? card.nav : null;
  const open = target ? () => { onClose(); nav!.open(target); } : undefined;
  return (
    <div
      onClick={open}
      role={open ? "button" : undefined}
      title={card.floating ? FLOATING_TITLE : open ? "Open document" : undefined}
      style={{
        background: card.isAnchor ? "var(--hz-dk-warning-bg, #fff7d6)" : "var(--hz-c-surface)",
        border: card.isAnchor ? "2px solid #d4a017" : card.floating ? "1.5px dashed #b6c6c0" : "1px solid var(--hz-c-border-subtle)",
        borderRadius: 12, padding: "9px 12px",
        opacity: card.cancelled ? 0.55 : 1,
        cursor: open ? "pointer" : "default",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: ".3px", textTransform: "uppercase", color: "var(--hz-c-ink-soft)" }}>
          {card.title}{card.isAnchor ? " · this document" : ""}
        </span>
        {card.status && (
          <span style={{ fontSize: 10, fontWeight: 700, color: "#5c6357", flex: "none" }}>{cardStatus(card)}</span>
        )}
      </div>
      <div
        className="money"
        style={{
          fontSize: 13, fontWeight: 800, color: "var(--hz-c-ink)", marginTop: 2,
          textDecoration: card.cancelled ? "line-through" : "none", wordBreak: "break-all",
        }}
      >
        {card.label}{card.floating ? " ~" : ""}
        {open && <span style={{ color: "var(--hz-c-primary)", fontWeight: 600, marginLeft: 6 }}>{"›"}</span>}
      </div>
      {card.fromLabels.length > 0 && (
        <div className="money" style={{ fontSize: 10, color: "var(--hz-c-ink-soft)", marginTop: 2 }}>
          From {card.fromLabels.join(", ")}{card.partial ? " · partial" : ""}
        </div>
      )}
    </div>
  );
}

function ChainConnector() {
  return (
    <div aria-hidden title={CHAIN_LEGEND} style={{ display: "flex", flexDirection: "column", alignItems: "center", width: 24, marginLeft: 14 }}>
      <div style={{ width: 2, height: 12, background: "#b3b8ac" }} />
      <div style={{ color: "#b3b8ac", fontSize: 9, lineHeight: 1, marginTop: -1 }}>{"▼"}</div>
    </div>
  );
}

function ChainSection({ title, groups, nav, onClose }: {
  title: string; groups: MobileMapCard[][]; nav?: FlowNav; onClose: () => void;
}) {
  if (groups.length === 0) return null;
  return (
    <div style={{ marginBottom: 16 }}>
      <div style={eyebrowStyle}>{title}</div>
      {groups.map((group, gi) => (
        <div key={group[0]?.key ?? gi}>
          {gi > 0 && <ChainConnector />}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {group.map((c) => <MapCard key={c.key} card={c} nav={nav} onClose={onClose} />)}
          </div>
        </div>
      ))}
    </div>
  );
}

function StockPathList({ rows, nav, onClose }: { rows: StockPathRow[]; nav?: FlowNav; onClose: () => void }) {
  if (rows.length === 0) return null;
  return (
    <div style={{ marginBottom: 16 }} data-testid="m-stock-path">
      <div style={eyebrowStyle}>Stock path</div>
      <div style={{ background: "var(--hz-c-surface)", border: "1px solid var(--hz-c-border-subtle)", borderRadius: 12, padding: "4px 12px" }}>
        {rows.map((r) => (
          <div key={r.key} style={{ padding: "8px 0", borderBottom: "1px solid #f0f2ee" }}>
            <div style={{ fontSize: 10.5, color: "var(--hz-c-ink-soft)", marginBottom: 4, wordBreak: "break-word" }}>{r.itemCode} x {r.qty}</div>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              {r.steps.map((st, i) => {
                const target = st.mobileModule && st.id ? { kind: "module" as const, moduleKey: st.mobileModule, id: st.id } : null;
                const open = target && nav && nav.can(target) ? () => { onClose(); nav.open(target); } : undefined;
                return (
                  <span key={`${st.type}-${st.label}-${i}`} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    {i > 0 && <span style={{ color: "#b3b8ac", fontSize: 10 }}>{"▸"}</span>}
                    <span
                      onClick={open}
                      role={open ? "button" : undefined}
                      title={st.title}
                      style={{ ...(st.type === "none" ? floatingChip : chipBase), cursor: open ? "pointer" : "default" }}
                    >
                      {st.type === "none" ? st.label : `${st.title} ${st.label}`}
                    </span>
                  </span>
                );
              })}
              <span style={{ color: "#b3b8ac", fontSize: 10 }}>{"▸"}</span>
              <span style={goodsChip}>{r.doLabel}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function MobileRelationshipMap({ type, id, label, onClose, nav }: {
  type: FlowNodeType;
  id: string;
  label?: string;
  onClose: () => void;
  nav?: FlowNav;
}) {
  const flowQ = useDocumentFlow(type, id);
  const covType = type === "po" || type === "grn" || type === "pi" ? type : null;
  const covQ = usePoSoCoverage(covType, covType ? id : null);
  const model = useMemo(
    () => buildMobileMapModel(flowQ.data, covQ.data),
    [flowQ.data, covQ.data],
  );
  const stockRows = useMemo(() => stockPathRows(flowQ.data?.stockPaths, type === "do" ? id : null), [flowQ.data, type, id]);
  const amendments = flowQ.data?.amendments ?? [];
  const poAmendments = flowQ.data?.poAmendments ?? [];
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [tab, setTab] = useState<"chain" | "full" | null>(null);
  const full = useMemo(
    () => layoutFlowGraph({ nodes: flowQ.data?.nodes ?? [], edges: flowQ.data?.edges ?? [], expanded, groupOver: FLOW_GROUP_OVER }),
    [flowQ.data, expanded],
  );
  const chainCovers = model.hasContent && !(flowQ.data?.nodes ?? []).some((n) => n.type === "st" || n.type === "sa" || n.type === "opening");
  const view = tab ?? (chainCovers ? "chain" : "full");
  const canOpenNode = (n: FlowNode) => {
    const target = flowDocNav(n);
    return !!target && !!nav && nav.can(target);
  };
  const openNode = (n: FlowNode) => {
    const target = flowDocNav(n);
    if (!target || !nav) return;
    onClose();
    nav.open(target);
  };
  const tabStyle = (on: boolean): React.CSSProperties => ({
    flex: 1, border: "1px solid var(--hz-c-border-subtle)", background: on ? "var(--hz-c-surface)" : "transparent",
    color: on ? "var(--hz-c-ink)" : "var(--hz-c-ink-soft)", fontFamily: "inherit", fontSize: 12, fontWeight: 700,
    padding: "7px 0", borderRadius: 999, cursor: "pointer",
  });

  return (
    <div className="hz-m" style={{ position: "fixed", inset: 0, zIndex: 80, display: "flex", flexDirection: "column", background: "var(--app-bg)" }}>
      <header className="hdr">
        <div className="hdr-row">
          <button className="back" onClick={onClose}><span className="chev">{"‹"}</span> Back</button>
        </div>
        <div className="eyebrow" style={{ marginTop: 7 }}>Relationship Map</div>
        <div className="scr-title money">{label || id}</div>
      </header>

      <div className="scroll hz-scroll" style={{ padding: 14, paddingBottom: 40 }}>
        {flowQ.isLoading && (
          <div style={{ fontSize: 11.5, color: "var(--hz-c-ink-soft)", textAlign: "center", padding: "26px 0" }}>Loading map{"…"}</div>
        )}
        {!!flowQ.isError && !flowQ.isLoading && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, background: "var(--red-bg, var(--hz-c-err-bg))", border: "1px solid #e6cccc", borderRadius: 12, padding: "11px 13px" }}>
            <span style={{ fontSize: 12, color: "var(--red, var(--hz-c-err))", fontWeight: 600 }}>Couldn't load the relationship map</span>
            <button onClick={() => flowQ.refetch()} style={{ border: "none", background: "transparent", color: "var(--red, var(--hz-c-err))", fontFamily: "inherit", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>Retry</button>
          </div>
        )}
        {!flowQ.isLoading && !flowQ.isError && (
          <div role="tablist" style={{ display: "flex", gap: 6, marginBottom: 12 }}>
            <button type="button" role="tab" aria-selected={view === "chain"} style={tabStyle(view === "chain")} onClick={() => setTab("chain")}>Chain</button>
            <button type="button" role="tab" aria-selected={view === "full"} style={tabStyle(view === "full")} onClick={() => setTab("full")}>Full map</button>
          </div>
        )}
        {!flowQ.isLoading && !flowQ.isError && view === "full" && full.items.length <= 1 && (
          <div style={{ fontSize: 11.5, color: "var(--hz-c-ink-soft)", textAlign: "center", padding: "26px 0" }}>No other document is linked to this one yet.</div>
        )}
        {!flowQ.isLoading && !flowQ.isError && view === "full" && full.items.length > 1 && (
          <FlowGraphList
            layout={full}
            floatingKeys={new Set()}
            canOpen={canOpenNode}
            onOpen={openNode}
            onToggleGroup={(k) => setExpanded((prev) => new Set([...prev, k]))}
          />
        )}
        {!flowQ.isLoading && !flowQ.isError && view === "chain" && !model.hasContent && (
          <div style={{ fontSize: 11.5, color: "var(--hz-c-ink-soft)", textAlign: "center", padding: "26px 0" }}>No linked documents.</div>
        )}

        {!flowQ.isLoading && !flowQ.isError && view === "chain" && model.hasContent && (
          <>
            <ChainSection title="Sales chain" groups={model.sales} nav={nav} onClose={onClose} />

            {model.pairings.length > 0 && (
              <div style={{ marginBottom: 16 }}>
                <div style={eyebrowStyle}>Sales ▸ Procurement pairing</div>
                <div style={{ background: "var(--hz-c-surface)", border: "1px solid var(--hz-c-border-subtle)", borderRadius: 12, padding: "4px 12px" }}>
                  {model.pairings.map((p) => {
                    const floating = p.identity === "floating";
                    const goods = p.identity === "shipped" || p.identity === "reserved";
                    const title = p.identity === "shipped"
                      ? `Goods shipped on ${p.via ?? "a delivery order"} - this order has the purchase order's goods`
                      : p.identity === "reserved"
                        ? "Stock held for this order - the purchase order's goods are on the shelf for it"
                        : floating ? FLOATING_TITLE : PROVENANCE_TITLE;
                    const chip = goods ? goodsChip : floating ? floatingChip : mutedChip;
                    const soOpen = p.soNav && nav && nav.can(p.soNav)
                      ? () => { onClose(); nav.open(p.soNav!); }
                      : undefined;
                    return (
                      <div key={`${p.identity}-${p.soDocNo}-${p.poLabel}-${p.via ?? ""}`} style={{ padding: "8px 0", borderBottom: "1px solid #f0f2ee" }}>
                        <div className={floating ? "animate-pulse" : undefined} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                          <span
                            onClick={soOpen}
                            role={soOpen ? "button" : undefined}
                            title={title}
                            style={{ ...chip, cursor: soOpen ? "pointer" : "default" }}
                          >
                            {p.soDocNo}{floating ? " ~" : ""}
                          </span>
                          <span style={{ color: "#b3b8ac", fontSize: 10 }}>{"▸"}</span>
                          <span style={chip} title={title}>{p.poLabel}</span>
                        </div>
                        <div style={{ fontSize: 10, color: "var(--hz-c-ink-soft)", marginTop: 3, lineHeight: 1.4 }}>{title}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <ChainSection title="Procurement chain" groups={model.purchase} nav={nav} onClose={onClose} />

            <StockPathList rows={stockRows} nav={nav} onClose={onClose} />

            {(amendments.length > 0 || poAmendments.length > 0) && (
              <div style={{ marginBottom: 16 }}>
                <div style={eyebrowStyle}>Amendments</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {amendments.map((a) => (
                    <span key={`soa-${a.id}`} style={mutedChip}>
                      {String(a.amendmentNo ?? "").trim() || `Amendment ${a.soDocNo}`}
                      {a.status ? ` · ${humaniseStatusKey(a.status)}` : ""}
                    </span>
                  ))}
                  {poAmendments.map((a) => (
                    <span key={`poa-${a.id}`} style={mutedChip}>
                      {String(a.amendmentNo ?? "").trim() || `Amendment ${a.poNumber}`}
                      {a.status ? ` · ${humaniseStatusKey(a.status)}` : ""}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 5, padding: "2px 2px 0" }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 10.5, color: "#5c6357" }}>
                <span style={{ width: 18, height: 0, borderTop: "3px solid #b3b8ac", flex: "none" }} />
                {CHAIN_LEGEND}
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 10.5, color: "#5c6357" }}>
                <span style={{ width: 18, height: 0, borderTop: "3px solid #d9ded4", flex: "none" }} />
                {PROVENANCE_LEGEND}
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 10.5, color: "#5c6357" }}>
                <span style={{ width: 18, height: 0, borderTop: "3px dashed #b6c6c0", flex: "none" }} />
                {FLOATING_LEGEND}
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
