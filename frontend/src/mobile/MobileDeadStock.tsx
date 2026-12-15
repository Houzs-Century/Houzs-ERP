/* Dead & Extra Stock on the phone (owner 2026-12-15): the same list as the
   desktop page, as cards, with the DS piece actions. Numbering many pieces at
   once and Add stock stay on the desktop page. */
import { useMemo, useState } from "react";
import { useDeadPieces, useDsTags, fmtSen, pieceNumberLabel, conditionLabel, DS_CONDITIONS, type DeadPiece, type DsCondition, type DsTag } from "../vendor/scm/lib/dead-stock-queries";
import { compactVariant } from "../vendor/scm/lib/ds-variant-rows";
import { primaryWhy, whyShort, whyTooltip } from "../vendor/scm/lib/dead-stock-why-label";
import { useDsPrint } from "../vendor/scm/lib/ds-print";
import { AllocateButton, ChangeRackButton, EditValueButton, ValueCell } from "../pages/scm-v2/ds/DsActions";
import { DsDetailBody } from "../pages/scm-v2/ds/DsDetail";

type Chip = "ALL" | "NONE" | "NUMBERED";
const CHIPS: Array<[Chip, string]> = [["ALL", "All"], ["NONE", "Not numbered"], ["NUMBERED", "Numbered"]];

const PieceCard = ({ p }: { p: DeadPiece }) => (
  <div className="so-row" style={{ cursor: "default" }}>
    <div className="so-row-head">
      <div>
        <div className="so-row-name">{p.itemCode}</div>
        <div style={{ fontSize: 10.5, color: "var(--mut)", fontWeight: 600, marginTop: 2 }}>{pieceNumberLabel(p)} · {p.warehouseCode} · {p.racks.join(", ") || "No rack"}</div>
      </div>
      <span className="spill">NO NUMBER</span>
    </div>
    <div style={{ fontSize: 12 }}>{compactVariant(p.variantKey) || (p.noVariant ? "No variant" : "-")}</div>
    {primaryWhy(p.why).primary && <div style={{ fontSize: 12 }} title={whyTooltip(p.why)}>Why: {whyShort(primaryWhy(p.why).primary!.cause)}</div>}
    <div style={{ fontSize: 12, color: "var(--mut)" }}>{p.qty} pcs · {fmtSen((p.unitCostSen ?? 0) * p.qty)}{p.idleDays != null ? ` · ${p.idleDays} days idle` : ""}</div>
  </div>
);

const DsCard = ({ t, onOpen, print }: { t: DsTag; onOpen: () => void; print: () => void }) => (
  <div className="so-row" style={{ cursor: "default" }}>
    <div className="so-row-head">
      <button type="button" onClick={onOpen} style={{ background: "none", border: 0, padding: 0, textAlign: "left" }}>
        <div className="so-row-name">{t.dsNo}{t.setSize > 1 ? ` · ${t.setSeq}/${t.setSize}` : ""}</div>
        <div style={{ fontSize: 10.5, color: "var(--mut)", fontWeight: 600, marginTop: 2 }}>{t.itemCode} · was {t.sourceBatchNo ?? "-"}</div>
      </button>
      {t.condition !== "GOOD" && <span className="spill">{conditionLabel(t.condition)}</span>}
    </div>
    <div style={{ fontSize: 12 }}>{compactVariant(t.variantKey) || "-"}</div>
    <div style={{ fontSize: 12 }}>{t.warehouseCode ?? "-"} · <strong>{t.rackLabel && t.rackLabel !== "-" ? `Rack ${t.rackLabel}` : "No rack"}</strong> · <ValueCell tag={t} text={fmtSen(t.unitCostSen)} /></div>
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
      <button type="button" className="chip" onClick={print}>{t.printCount ? "Reprint" : "Print"}</button>
      <ChangeRackButton tag={t} />
      <EditValueButton tag={t} />
      <AllocateButton tag={t} />
    </div>
  </div>
);

export function MobileDeadStock({ onBack, onOpen }: { onBack: () => void; onOpen: (dsNo: string) => void }) {
  const pieces = useDeadPieces();
  const tags = useDsTags(null);
  const dsPrint = useDsPrint();
  const [chip, setChip] = useState<Chip>("ALL");
  const [q, setQ] = useState("");
  const [cond, setCond] = useState<DsCondition | null>(null);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const hit = (xs: Array<string | null | undefined>) => !needle || xs.some((x) => (x ?? "").toLowerCase().includes(needle));
    const ps = (pieces.data?.pieces ?? []).filter((p) => hit([p.itemCode, p.batchNo, p.productName]));
    const ts = (tags.data ?? []).filter((t) => t.freeQty > 0 && hit([t.dsNo, t.itemCode, t.sourceBatchNo]));
    return {
      ps: chip !== "NUMBERED" && !cond ? ps : [],
      ts: chip === "NONE" ? [] : ts.filter((t) => !cond || t.condition === cond),
    };
  }, [pieces.data, tags.data, chip, q, cond]);
  return (
    <div className="hz-m" style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <header className="hdr">
        <div className="hdr-row">
          <button className="back" onClick={onBack}><span className="chev">‹</span> Back</button>
          <span className="eyebrow">Warehouse</span>
        </div>
        <div className="hdr-row" style={{ marginTop: 2 }}><div className="scr-title">Dead &amp; Extra Stock</div></div>
      </header>
      <div className="hz-scroll" style={{ flex: 1, overflowY: "auto", padding: 14, paddingBottom: 40, display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="searchbar" style={{ flex: "none" }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="DS number, batch, item, SO" aria-label="Search dead stock" />
        </div>
        <div className="chips" style={{ flex: "none" }}>
          {CHIPS.map(([k, label]) => (
            <button key={k} className={`chip${chip === k ? " on" : ""}`} aria-pressed={chip === k} onClick={() => setChip(k)}>{label}</button>
          ))}
        </div>
        <div className="chips" style={{ flex: "none" }}>
          <button className={`chip${cond == null ? " on" : ""}`} aria-pressed={cond == null} onClick={() => setCond(null)}>Any condition</button>
          {DS_CONDITIONS.map((k) => (
            <button key={k} className={`chip${cond === k ? " on" : ""}`} aria-pressed={cond === k} onClick={() => setCond(k)}>{conditionLabel(k)}</button>
          ))}
        </div>
        {pieces.isLoading || tags.isLoading ? <div style={{ color: "var(--mut)" }}>Loading...</div> : null}
        {/^[A-Z]{1,4}-DS\d+$/i.test(q.trim()) && !rows.ts.some((t) => t.dsNo.toLowerCase() === q.trim().toLowerCase()) && (
          <button type="button" className="chip" onClick={() => onOpen(q.trim().toUpperCase())}>Open {q.trim().toUpperCase()} (not dead stock now)</button>
        )}
        {rows.ts.map((t) => <DsCard key={`${t.dsNo}:${t.setSeq}`} t={t} onOpen={() => onOpen(t.dsNo)} print={() => void dsPrint.print([t])} />)}
        {rows.ps.map((p) => <PieceCard key={p.key} p={p} />)}
        {!pieces.isLoading && !tags.isLoading && rows.ts.length + rows.ps.length === 0 && <div style={{ color: "var(--mut)" }}>Nothing here.</div>}
      </div>
    </div>
  );
}

export function MobileDsDetail({ dsNo, onBack }: { dsNo: string; onBack: () => void }) {
  return (
    <div className="hz-m" style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <header className="hdr">
        <div className="hdr-row">
          <button className="back" onClick={onBack}><span className="chev">‹</span> Back</button>
          <span className="eyebrow">DS number</span>
        </div>
        <div className="hdr-row" style={{ marginTop: 2 }}><div className="scr-title">{dsNo}</div></div>
      </header>
      <div className="hz-scroll" style={{ flex: 1, overflowY: "auto", padding: 14, paddingBottom: 40 }}>
        <DsDetailBody dsNo={dsNo} big />
      </div>
    </div>
  );
}
