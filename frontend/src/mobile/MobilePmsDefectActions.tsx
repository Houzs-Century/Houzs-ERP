import { createContext, useContext, useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { api } from "../api/client";
import { fmtDateTime } from "../../../shared/src/vendor/shared/format";
import { useNotify } from "../vendor/scm/components/NotifyDialog";
import { parseDefectCaption } from "../pages/projects/defectRemark";
import {
  defectActionLabel,
  defectStage,
  REVIEWER_DEFECT_ACTIONS,
  PURCHASER_DEFECT_ACTIONS,
  type DefectActionTone,
} from "../pages/projects/defectReviewer";

const TONE_STYLE: Record<DefectActionTone | "fresh", { border: string; color: string; activeBg: string }> = {
  done: { border: "var(--hz-dk-primary-line, #bcdcd7)", color: "var(--hz-c-synced)", activeBg: "var(--hz-c-synced-bg)" },
  escalate: { border: "var(--hz-dk-err-line, #e6bcbc)", color: "var(--hz-dk-err, #b4362f)", activeBg: "var(--hz-dk-err-bg, #f7e3e3)" },
  progress: { border: "var(--hz-dk-warning-line, #e6d2a0)", color: "var(--hz-dk-accent, #a9771a)", activeBg: "var(--hz-c-warning-bg)" },
  fresh: { border: "var(--hz-dk-warning-line, #e6d2a0)", color: "var(--hz-c-warning-text)", activeBg: "var(--hz-c-warning-bg)" },
};

function statusTone(status: string): DefectActionTone | "fresh" {
  const stage = defectStage(status);
  if (stage === "resolved") return "done";
  if (stage === "fresh") return "fresh";
  return status.toLowerCase() === "in_progress" ? "progress" : "escalate";
}

// A small image preview so people can tell what a defect photo is WITHOUT
// opening it (owner 2026-09-28: "make it can see a bit picture inside without
// click in"). Blob-URL'd through the same auth'd fetch the full-size viewer
// uses; revoked on unmount. Non-images render nothing. Kept local (not the
// MobilePMS R2Thumb, which is unexported and in a file at its size ceiling).
function DefectThumb({ r2Key, contentType }: { r2Key?: string | null; contentType?: string | null }) {
  const [url, setUrl] = useState<string | null>(null);
  const isImage = /^image\//i.test(contentType ?? "");
  useEffect(() => {
    if (!r2Key || !isImage) return;
    let live = true;
    let made: string | null = null;
    api
      .fetchBlobUrl(`/api/projects/attachments/${r2Key}`)
      .then((u) => { if (live) { made = u; setUrl(u); } else URL.revokeObjectURL(u); })
      .catch(() => { if (live) setUrl(null); });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [r2Key, isImage]);
  if (!r2Key || !isImage) return null;
  const box: CSSProperties = { width: 72, height: 58, borderRadius: 7, border: "1px solid var(--hz-c-border-subtle)", overflow: "hidden", flex: "none" };
  return url
    ? <img src={url} alt="" style={{ ...box, objectFit: "cover", display: "block" }} />
    : <div className="ph" style={box} />;
}

// ── Defect-file ACTION TIMELINE (owner 2026-07-29) ──────────────
// Append-only Ongoing / Done log the purchaser (Sim) + BD stamp on each
// defect-list upload — every save ADDS an entry (status · name · time +
// optional remark); history is never overwritten. Mirrors the desktop
// TaskAttachmentRow timeline; provided by ProjectDetailView.
export type AttachmentAction = {
  id: number;
  attachment_id: number;
  status: string;
  remark: string | null;
  user_name?: string | null;
  created_at: string;
};
export const DefectActionsCtx = createContext<{
  actions: AttachmentAction[];
  canReview: boolean;
  canPurchase: boolean;
  reload: () => void;
} | null>(null);

export function DefectFileActions({
  att,
  wide = false,
}: {
  att: { id: number; r2_key?: string; content_type?: string | null; caption?: string | null };
  /** B2 big-preview layout (owner 2026-09-30): the card already shows the
   *  photo full-width, so skip the small thumb; the Model/Reason strip and
   *  the Done/Replace pair render full-width under the preview instead. */
  wide?: boolean;
}) {
  const ctx = useContext(DefectActionsCtx);
  const [draft, setDraft] = useState<string | null>(null);
  const [remark, setRemark] = useState("");
  const [saving, setSaving] = useState(false);
  const notify = useNotify();
  if (!ctx) return null;
  // The photo's own Model + Reason, shown to EVERY viewer (owner 2026-09-28:
  // "make it these remark appear on mobilepms for all user can see this defect"
  // — previously the caption rendered only in the hidden tasklist, so nobody on
  // the card view, Shukor included, could read it). Above the action timeline
  // and never gated on review/purchase rights.
  const { model, reason } = parseDefectCaption(att.caption);
  const list = ctx.actions.filter((x) => x.attachment_id === att.id);
  const latest = list.length ? list.reduce((m, a) => (a.id > m.id ? a : m)) : null;
  const stage = defectStage(latest?.status);
  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await api.post(`/api/projects/checklist/attachments/${att.id}/actions`, { status: draft, remark });
      setDraft(null);
      setRemark("");
      ctx.reload();
    } catch (e) {
      await notify({
        title: "Not saved",
        body: e instanceof Error ? e.message : "Please try again.",
        tone: "error",
      });
    } finally {
      setSaving(false);
    }
  };
  const ts = (v: string) => fmtDateTime(v);
  const wideBtn: CSSProperties | undefined = wide
    ? { flex: 1, padding: "9px 0", fontSize: 12.5, borderRadius: 9, textAlign: "center" }
    : undefined;
  return (
    <div style={{ paddingLeft: wide ? 0 : 2 }}>
      {wide ? (
        (model || reason) && (
          <div style={{ background: "var(--hz-dk-surface-2, #faf9f5)", borderLeft: "3px solid var(--hz-dk-warning-line, #d8a85a)", borderRadius: 7, padding: "7px 10px", fontSize: 11.5, lineHeight: 1.45, color: "var(--hz-c-ink-secondary)", marginTop: 6, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
            {model && <div><b style={{ color: "var(--hz-c-accent)" }}>Model:</b> {model}</div>}
            {reason && <div><b style={{ color: "var(--hz-c-accent)" }}>Reason:</b> {reason}</div>}
          </div>
        )
      ) : (
        (att.r2_key || model || reason) && (
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 4 }}>
            <DefectThumb r2Key={att.r2_key} contentType={att.content_type} />
            {(model || reason) && (
              <div style={{ fontSize: 11.5, color: "var(--hz-dk-ink-muted, #6b6f63)", minWidth: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                {model && <div><b style={{ color: "var(--hz-dk-ink-soft, #8c968a)" }}>Model:</b> {model}</div>}
                {reason && <div><b style={{ color: "var(--hz-dk-ink-soft, #8c968a)" }}>Reason:</b> {reason}</div>}
              </div>
            )}
          </div>
        )
      )}
      {((stage === "fresh" && ctx.canReview) || (stage === "purchaser" && ctx.canPurchase)) && (
        <div style={{ display: "flex", gap: 6, marginTop: wide ? 8 : 2, flexWrap: "wrap" }}>
          {(stage === "fresh" ? REVIEWER_DEFECT_ACTIONS : PURCHASER_DEFECT_ACTIONS).map((a) => {
            const t = TONE_STYLE[a.tone];
            return (
              <button
                key={a.status}
                className="tinybtn"
                disabled={saving}
                style={{ ...wideBtn, background: draft === a.status ? t.activeBg : "var(--hz-c-surface)", borderColor: t.border, color: t.color, fontWeight: draft === a.status ? 800 : 700 }}
                onClick={() => { setDraft(a.status); setRemark(""); }}
              >
                {a.label}
              </button>
            );
          })}
        </div>
      )}
      {draft && (
        <div style={{ marginTop: 6 }}>
          <textarea className="fld-i" value={remark} disabled={saving} rows={2} onChange={(e) => setRemark(e.target.value)} placeholder="Add a remark (optional)…" style={{ fontSize: 12, padding: "5px 8px", resize: "vertical" }} />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 4 }}>
            <button className="tinybtn" disabled={saving} onClick={() => { setDraft(null); setRemark(""); }}>Cancel</button>
            <button className="tinybtn" disabled={saving} style={{ background: "#11140f", borderColor: "var(--hz-dk-ink, #11140f)", color: "#fff" }} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>
          </div>
        </div>
      )}
      {list.length > 0 && (
        <div style={{ marginTop: 6, borderTop: "1px solid var(--hz-dk-border-subtle, #eceee9)", paddingTop: 6, display: "flex", flexDirection: "column", gap: 6 }}>
          {[...list].reverse().map((a) => (
            <div key={a.id}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                {(() => { const t = TONE_STYLE[statusTone(a.status)]; return (<>
                  <span style={{ width: 6, height: 6, borderRadius: 3, background: t.color, flex: "none" }} />
                  <span className="rbadge" style={{ background: t.activeBg, color: t.color }}>{defectActionLabel(a.status)}</span>
                </>); })()}
                <span style={{ fontSize: 10.5, color: "var(--hz-c-ink-soft)" }}>{a.user_name || "—"} · {ts(a.created_at)}</span>
              </div>
              {a.remark && <div style={{ fontSize: 11.5, color: "var(--hz-dk-ink-muted, #6b6f63)", marginLeft: 12, marginTop: 2, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{a.remark}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
