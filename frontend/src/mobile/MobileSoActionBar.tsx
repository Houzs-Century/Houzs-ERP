import { useState, type ReactNode } from "react";
import { Check, Copy, MoreHorizontal, Pencil, Plus, Trash2, Truck, XCircle } from "lucide-react";
import { CONVERT_TO_DO_DRAFT_LABEL } from "../lib/so-transfer-to-do";
import { ADD_LINE_LABEL } from "../vendor/scm/lib/add-line-handoff";
import { useSmallViewport } from "../hooks/useSmallViewport";
import { useSoDoDraftAction } from "./MobileSoDoDraftButton";

type MoreRow = { key: string; label: string; hint: string; icon: ReactNode; tabIcon: ReactNode; danger: boolean; disabled: boolean; run: () => void };

function sheetMotionOn(): boolean {
  return typeof window.matchMedia === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function MoreSheet({ docNo, rows, note, onClose }: { docNo: string; rows: readonly MoreRow[]; note: string | null; onClose: () => void }) {
  const [closing, setClosing] = useState(false);
  const close = () => { if (sheetMotionOn()) setClosing(true); else onClose(); };
  return (
    <div className={closing ? "sheet-bd sheet-slide closing" : "sheet-bd sheet-slide"} onClick={close}>
      <div className="sheet" role="dialog" aria-label="More actions" onClick={(e) => e.stopPropagation()} onAnimationEnd={(e) => { if (closing && e.target === e.currentTarget) onClose(); }}>
        <div className="grab" />
        <div className="sheet-head" style={{ alignItems: "center" }}>
          <div>
            <div style={{ fontSize: 16, lineHeight: "22px", fontWeight: 800, color: "var(--ink)" }}>More actions</div>
            <div style={{ fontSize: 12, lineHeight: "16px", color: "var(--mut)" }}>{docNo}</div>
          </div>
          <button type="button" className="sheet-x" onClick={close} aria-label="Close">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 14px)" }}>
          {rows.map((r, i) => (
            <button key={r.key} type="button" disabled={r.disabled} onClick={() => { close(); r.run(); }}
              style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", minHeight: 54, padding: "7px 16px", background: "#fff", border: 0, borderTop: r.danger ? "6px solid #f2f4f0" : i ? "1px solid #eef0ec" : 0, textAlign: "left", fontFamily: "inherit", cursor: "pointer", opacity: r.disabled ? 0.4 : 1 }}>
              <span aria-hidden style={{ flex: "none", width: 36, height: 36, borderRadius: 10, display: "flex", alignItems: "center", justifyContent: "center", background: r.danger ? "var(--red-bg)" : "var(--brand-bg)", color: r.danger ? "var(--red)" : "var(--brand)" }}>{r.icon}</span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 15, lineHeight: "20px", fontWeight: 700, color: r.danger ? "var(--red)" : "var(--ink)" }}>{r.label}</span>
                <span style={{ display: "block", fontSize: 12, lineHeight: "16px", color: "var(--mut)" }}>{r.hint}</span>
              </span>
            </button>
          ))}
          {note && <div style={{ textAlign: "center", fontSize: 11, color: "var(--mut2)", padding: "10px 16px 0" }}>{note}</div>}
        </div>
      </div>
    </div>
  );
}

type Tab = { key: string; label: string; icon: ReactNode; tone: "brand" | "danger" | "primary"; disabled: boolean; run: () => void };

/** Widest a plain tab may be tapped: the space left between two tabs does nothing (owner 2026-12-15). */
export const TAB_TAP_WIDTH = 124;

function TabBar({ tabs }: { tabs: readonly Tab[] }) {
  return (
    <div style={{ display: "flex", alignItems: "stretch", gap: 12 }}>
      {tabs.map((t) => (
        <div key={t.key} data-tab-slot style={{ flex: t.tone === "primary" ? 1.25 : 1, minWidth: 0, display: "flex", justifyContent: "center" }}>
          <button type="button" disabled={t.disabled} onClick={t.run}
            style={{ width: "100%", maxWidth: t.tone === "primary" ? "none" : TAB_TAP_WIDTH, minHeight: 52, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 4, padding: "4px 2px", border: 0, borderRadius: 12, fontFamily: "inherit", cursor: "pointer", background: t.tone === "primary" ? "var(--brand)" : "transparent", color: t.tone === "primary" ? "#fff" : t.tone === "danger" ? "var(--red)" : "var(--brand)", opacity: t.disabled ? 0.4 : 1 }}>
            <span aria-hidden style={{ display: "flex" }}>{t.icon}</span>
            <span style={{ fontSize: 12, lineHeight: "15px", fontWeight: 700, whiteSpace: "nowrap" }}>{t.label}</span>
          </button>
        </div>
      ))}
    </div>
  );
}

/** Submitted-SO action bar. Phone: Edit in one tap, the rest behind More. Tablet: every action as a tab in one row, the red one first. */
export function MobileSoActionBar({ docNo, busy, editLocked, addLineLocked, onEdit, onAddLine, onCopy, onRequestCancel, doDraftSo, onDoDraftCreated }: {
  docNo: string;
  busy: boolean;
  editLocked: boolean;
  addLineLocked: boolean;
  onEdit: (() => void) | null;
  onAddLine: (() => void) | null;
  onCopy: (() => void) | null;
  onRequestCancel: (() => void) | null;
  doDraftSo: { doc_no: string; status: string | null; on_hold: boolean | null; has_undelivered: boolean | null };
  onDoDraftCreated: ((doId: string) => void) | null;
}) {
  const [open, setOpen] = useState(false);
  const phone = useSmallViewport();
  const doDraft = useSoDoDraftAction(doDraftSo, onDoDraftCreated);
  const editOff = busy || editLocked || !onEdit;

  const rows: MoreRow[] = [];
  if (onAddLine) rows.push({ key: "add-line", label: ADD_LINE_LABEL, hint: "Add an item to this order", icon: <Plus size={18} />, tabIcon: <Plus size={22} />, danger: false, disabled: busy || addLineLocked, run: onAddLine });
  if (doDraft.offered) rows.push({ key: "do-draft", label: CONVERT_TO_DO_DRAFT_LABEL, hint: "Start a delivery order", icon: <Truck size={18} />, tabIcon: <Truck size={22} />, danger: false, disabled: busy || doDraft.pending, run: () => void doDraft.run() });
  if (onCopy) rows.push({ key: "copy", label: "Copy as new", hint: "New order with the same lines", icon: <Copy size={18} />, tabIcon: <Copy size={22} />, danger: false, disabled: busy, run: onCopy });
  if (onRequestCancel) rows.push({ key: "cancel", label: "Request cancel", hint: "Ask the coordinator to cancel", icon: <XCircle size={18} />, tabIcon: <XCircle size={22} />, danger: true, disabled: busy, run: onRequestCancel });

  if (!phone) {
    const asTab = (r: MoreRow): Tab => ({ key: r.key, label: r.label, icon: r.tabIcon, tone: r.danger ? "danger" : "brand", disabled: r.disabled, run: r.run });
    const tabs: Tab[] = [
      ...rows.filter((r) => r.danger).map(asTab),
      { key: "edit", label: busy ? "Working…" : "Edit", icon: <Pencil size={22} />, tone: "brand", disabled: editOff, run: () => onEdit?.() },
      ...rows.filter((r) => !r.danger).map(asTab),
    ];
    return <TabBar tabs={tabs} />;
  }

  return (
    <>
      <div style={{ display: "flex", gap: 9 }}>
        <button type="button" className="btn" style={{ flex: 1, height: 48, padding: 0, display: "flex", alignItems: "center", justifyContent: "center", gap: 7, opacity: editOff ? 0.4 : 1 }} disabled={editOff} onClick={() => onEdit?.()}>
          <Pencil size={17} aria-hidden />
          {busy ? "Working…" : "Edit"}
        </button>
        {rows.length > 0 && (
          <button type="button" className="btn-ghost" style={{ flex: "none", width: 112 }} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
            More
            <MoreHorizontal size={18} aria-hidden />
          </button>
        )}
      </div>
      {open && <MoreSheet docNo={docNo} rows={rows} note={onRequestCancel ? null : "Items locked"} onClose={() => setOpen(false)} />}
    </>
  );
}

const createSoLabel = (phone: boolean): string => (phone ? "Create SO" : "Create Sales Order");

/** The draft banner sentence, naming the confirm button as this screen width labels it. */
export function MobileSoDraftHint() {
  return <>This order is not confirmed yet. Review it and tap {createSoLabel(useSmallViewport())} to confirm.</>;
}

/** Draft-SO action bar. Phone: Edit Draft and Create SO in one tap, the rest behind More. Tablet: all four as tabs, Discard first, Create last. */
export function MobileSoDraftActionBar({ docNo, busy, locked, onEdit, onCreate, onAddLine, onDiscard }: {
  docNo: string;
  busy: boolean;
  locked: boolean;
  onEdit: (() => void) | null;
  onCreate: () => void;
  onAddLine: (() => void) | null;
  onDiscard: () => void;
}) {
  const [open, setOpen] = useState(false);
  const phone = useSmallViewport();
  const off = busy || locked;

  const rows: MoreRow[] = [];
  if (onAddLine) rows.push({ key: "add-line", label: ADD_LINE_LABEL, hint: "Add an item to this draft", icon: <Plus size={18} />, tabIcon: <Plus size={22} />, danger: false, disabled: off, run: onAddLine });
  rows.push({ key: "discard", label: "Discard draft", hint: "Delete this draft for good", icon: <Trash2 size={18} />, tabIcon: <Trash2 size={22} />, danger: true, disabled: busy, run: onDiscard });

  if (!phone) {
    const tabs: Tab[] = [{ key: "discard", label: "Discard draft", icon: <Trash2 size={22} />, tone: "danger", disabled: busy, run: onDiscard }];
    tabs.push({ key: "edit", label: "Edit Draft", icon: <Pencil size={22} />, tone: "brand", disabled: off || !onEdit, run: () => onEdit?.() });
    if (onAddLine) tabs.push({ key: "add-line", label: ADD_LINE_LABEL, icon: <Plus size={22} />, tone: "brand", disabled: off, run: onAddLine });
    tabs.push({ key: "create", label: busy ? "Working…" : createSoLabel(false), icon: <Check size={22} strokeWidth={2.6} />, tone: "primary", disabled: off, run: onCreate });
    return <TabBar tabs={tabs} />;
  }

  return (
    <>
      <div style={{ display: "flex", gap: 9 }}>
        <button type="button" className="btn-ghost" style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap", fontSize: "clamp(13px, 4vw, 15px)", opacity: off ? 0.55 : 1 }} disabled={off || !onEdit} onClick={() => onEdit?.()}>Edit Draft</button>
        <button type="button" className="btn" style={{ flex: 1, minWidth: 0, height: 48, padding: 0, border: "1.5px solid transparent", whiteSpace: "nowrap", fontSize: "clamp(13px, 4vw, 15px)", opacity: off ? 0.55 : 1 }} disabled={off} onClick={onCreate}>{busy ? "Working…" : createSoLabel(true)}</button>
        <button type="button" className="btn-ghost" style={{ flex: "none", width: 48 }} aria-label="More" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
          <MoreHorizontal size={20} aria-hidden />
        </button>
      </div>
      {open && <MoreSheet docNo={docNo} rows={rows} note={null} onClose={() => setOpen(false)} />}
    </>
  );
}
