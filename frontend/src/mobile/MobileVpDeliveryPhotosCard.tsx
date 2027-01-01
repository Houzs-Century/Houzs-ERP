import type { VpTone } from "../lib/venturePortalFeed";
import { VP_PHOTOS_ABOUT, VP_PHOTOS_ASK, VP_PHOTOS_TITLE, useVpPhotos, vpPhotosProblemLine, vpPhotosState } from "../lib/venturePortalDeliveryPhotos";

const INK: Record<VpTone, string> = {
  good: "var(--hz-dk-primary, #11564e)",
  bad: "var(--hz-dk-err, #8f2222)",
  wait: "var(--hz-dk-warning-text, #7a4f1f)",
  off: "var(--hz-dk-ink-muted, #5f6459)",
};
const QUIET = { background: "var(--hz-c-surface)", color: "var(--hz-c-primary)", border: "1px solid var(--hz-c-border)" };
const SMALL = { fontSize: 12, lineHeight: 1.45, color: "var(--hz-c-ink)" };

/** 2990's delivery photos on the phone's Venture Portal Feed screen. */
export function MobileVpDeliveryPhotosCard() {
  const { data, sending, problem, reload, busy, asking, setAsking, note, turn, resend } = useVpPhotos();
  const state = data ? vpPhotosState(data) : null;
  const saving = busy === "switch";

  return (
    <section aria-label={VP_PHOTOS_TITLE} className="card" style={{ padding: 13, marginBottom: 12 }}>
      <div style={{ fontSize: 13.5, fontWeight: 800, marginBottom: 3 }}>{VP_PHOTOS_TITLE}</div>
      <div style={{ fontSize: 11, lineHeight: 1.45, color: "var(--hz-c-ink-muted)" }}>{VP_PHOTOS_ABOUT}</div>
      {problem ? (
        <>
          <div style={{ fontSize: 12.5, marginTop: 9, color: INK.bad }}>Could not read the delivery photos: {problem}</div>
          <button className="btn" style={{ ...QUIET, marginTop: 9 }} onClick={reload}>Try again</button>
        </>
      ) : null}
      {!data && !problem ? <div style={{ ...SMALL, marginTop: 9 }}>Checking</div> : null}
      {state ? <div style={{ fontSize: 12.5, fontWeight: 700, marginTop: 9, color: INK[state.tone] }}>{state.headline}</div> : null}
      {state?.detail ? <div style={{ ...SMALL, marginTop: 4 }}>{state.detail}</div> : null}
      {note ? <div role="status" style={{ fontSize: 12.5, marginTop: 8, color: INK[note.tone] }}>{note.text}</div> : null}

      {data?.canManage && data.on ? (
        <button className="btn" style={{ ...QUIET, marginTop: 11, color: INK.bad }} disabled={saving} onClick={() => void turn(false)}>{saving ? "Saving" : "Turn off"}</button>
      ) : null}
      {data?.canManage && !data.on && !asking ? (
        <button className="btn" style={{ ...QUIET, marginTop: 11 }} onClick={() => setAsking(true)}>Turn on</button>
      ) : null}
      {data?.canManage && !data.on && asking ? (
        <div style={{ marginTop: 11, background: "rgba(161,106,46,.09)", borderRadius: 11, padding: 11 }}>
          <div style={SMALL}>{VP_PHOTOS_ASK}</div>
          <button className="btn" style={{ marginTop: 9 }} disabled={saving} onClick={() => void turn(true)}>{saving ? "Saving" : "Yes, turn on"}</button>
          <button className="btn" style={{ ...QUIET, marginTop: 8 }} disabled={saving} onClick={() => setAsking(false)}>Keep off</button>
        </div>
      ) : null}

      {data?.summary.notes.map((p) => (
        <div key={p.deliveryId} style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--hz-c-border)" }}>
          <div style={{ fontFamily: "ui-monospace, monospace", fontSize: 12.5, fontWeight: 700, color: p.outcome === "failed" ? INK.bad : undefined }}>{p.doNo}</div>
          <div style={{ ...SMALL, marginTop: 3, wordBreak: "break-word" }}>{vpPhotosProblemLine(p, sending)}</div>
          {data.canManage && p.outcome !== "retry" ? (
            <button className="btn" style={{ ...QUIET, marginTop: 8, padding: 10, fontSize: 13 }} disabled={busy === `row:${p.deliveryId}`} onClick={() => void resend(p)}>
              {busy === `row:${p.deliveryId}` ? "Saving" : "Send again"}
            </button>
          ) : null}
        </div>
      ))}
    </section>
  );
}
