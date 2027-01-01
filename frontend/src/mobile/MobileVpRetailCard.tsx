import type { VpStatus, VpTone } from "../lib/venturePortalFeed";
import { VP_RETAIL_ABOUT, VP_RETAIL_TITLE, useVpRetailSend, vpRetailState } from "../lib/venturePortalRetail";

const INK: Record<VpTone, string> = {
  good: "var(--hz-dk-primary, #11564e)",
  bad: "var(--hz-dk-err, #8f2222)",
  wait: "var(--hz-dk-warning-text, #7a4f1f)",
  off: "var(--hz-dk-ink-muted, #5f6459)",
};

/** 2990's price list on the phone's Venture Portal Feed screen. */
export function MobileVpRetailCard({ status, onChanged }: { status: VpStatus; onChanged: () => void }) {
  const { busy, note, send } = useVpRetailSend(onChanged);
  const state = vpRetailState(status);

  return (
    <div className="card" style={{ padding: 13, marginBottom: 12 }}>
      <div style={{ fontSize: 13.5, fontWeight: 800, marginBottom: 3 }}>{VP_RETAIL_TITLE}</div>
      <div style={{ fontSize: 11, lineHeight: 1.45, color: "var(--hz-c-ink-muted)" }}>{VP_RETAIL_ABOUT}</div>
      <div style={{ fontSize: 12.5, fontWeight: 700, marginTop: 9, color: INK[state.tone] }}>{state.headline}</div>
      {state.detail ? <div style={{ fontSize: 12, marginTop: 4, color: "var(--hz-c-ink)" }}>{state.detail}</div> : null}
      {state.technical ? (
        <div style={{ fontFamily: "ui-monospace, monospace", fontSize: 11, marginTop: 5, color: "var(--hz-c-ink-muted)", wordBreak: "break-word" }}>
          {state.technical}
        </div>
      ) : null}
      {note ? <div role="status" style={{ fontSize: 12.5, marginTop: 8, color: INK[note.tone] }}>{note.text}</div> : null}
      {status.canManage ? (
        <button
          className="btn"
          style={{ marginTop: 11, background: "var(--hz-c-surface)", color: "var(--hz-c-primary)", border: "1px solid var(--hz-c-border)" }}
          disabled={busy || !status.feed.enabled}
          onClick={() => void send()}
        >
          {busy ? "Sending" : "Send price list again"}
        </button>
      ) : null}
    </div>
  );
}
