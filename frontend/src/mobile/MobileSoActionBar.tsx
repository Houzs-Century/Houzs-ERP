import { useState, type ReactNode } from "react";
import { Copy, MoreHorizontal, Pencil, Plus, Truck, XCircle } from "lucide-react";
import { CONVERT_TO_DO_DRAFT_LABEL } from "../lib/so-transfer-to-do";
import { ADD_LINE_LABEL } from "../vendor/scm/lib/add-line-handoff";
import { useSoDoDraftAction } from "./MobileSoDoDraftButton";

type MoreRow = { key: string; label: string; hint: string; icon: ReactNode; danger: boolean; disabled: boolean; run: () => void };

/** Submitted-SO action bar on the phone: Edit in one tap, every other action behind More. */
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
  const doDraft = useSoDoDraftAction(doDraftSo, onDoDraftCreated);
  const editOff = busy || editLocked || !onEdit;

  const rows: MoreRow[] = [];
  if (onAddLine) rows.push({ key: "add-line", label: ADD_LINE_LABEL, hint: "Add an item to this order", icon: <Plus size={18} />, danger: false, disabled: busy || addLineLocked, run: onAddLine });
  if (doDraft.offered) rows.push({ key: "do-draft", label: CONVERT_TO_DO_DRAFT_LABEL, hint: "Start a delivery order", icon: <Truck size={18} />, danger: false, disabled: busy || doDraft.pending, run: () => void doDraft.run() });
  if (onCopy) rows.push({ key: "copy", label: "Copy as new", hint: "New order with the same lines", icon: <Copy size={18} />, danger: false, disabled: busy, run: onCopy });
  if (onRequestCancel) rows.push({ key: "cancel", label: "Request cancel", hint: "Ask the coordinator to cancel", icon: <XCircle size={18} />, danger: true, disabled: busy, run: onRequestCancel });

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
      {open && (
        <div className="sheet-bd" onClick={() => setOpen(false)}>
          <div className="sheet" role="dialog" aria-label="More actions" onClick={(e) => e.stopPropagation()}>
            <div className="grab" />
            <div className="sheet-head" style={{ alignItems: "center" }}>
              <div>
                <div style={{ fontSize: 16, lineHeight: "22px", fontWeight: 800, color: "var(--ink)" }}>More actions</div>
                <div style={{ fontSize: 12, lineHeight: "16px", color: "var(--mut)" }}>{docNo}</div>
              </div>
              <button type="button" className="sheet-x" onClick={() => setOpen(false)} aria-label="Close">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </div>
            <div style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 14px)" }}>
              {rows.map((r, i) => (
                <button key={r.key} type="button" disabled={r.disabled} onClick={() => { setOpen(false); r.run(); }}
                  style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", minHeight: 54, padding: "7px 16px", background: "#fff", border: 0, borderTop: r.danger ? "6px solid #f2f4f0" : i ? "1px solid #eef0ec" : 0, textAlign: "left", fontFamily: "inherit", cursor: "pointer", opacity: r.disabled ? 0.4 : 1 }}>
                  <span aria-hidden style={{ flex: "none", width: 36, height: 36, borderRadius: 10, display: "flex", alignItems: "center", justifyContent: "center", background: r.danger ? "var(--red-bg)" : "var(--brand-bg)", color: r.danger ? "var(--red)" : "var(--brand)" }}>{r.icon}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: "block", fontSize: 15, lineHeight: "20px", fontWeight: 700, color: r.danger ? "var(--red)" : "var(--ink)" }}>{r.label}</span>
                    <span style={{ display: "block", fontSize: 12, lineHeight: "16px", color: "var(--mut)" }}>{r.hint}</span>
                  </span>
                </button>
              ))}
              {!onRequestCancel && <div style={{ textAlign: "center", fontSize: 11, color: "var(--mut2)", padding: "10px 16px 0" }}>Items locked</div>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
