import { Button } from "../components/Button";
import { cn } from "../lib/utils";
import type { VpTone } from "../lib/venturePortalFeed";
import { VP_PHOTOS_ABOUT, VP_PHOTOS_ASK, VP_PHOTOS_TITLE, useVpPhotos, vpPhotosProblemLine, vpPhotosState } from "../lib/venturePortalDeliveryPhotos";

const INK: Record<VpTone, string> = {
  good: "text-synced",
  bad: "text-err",
  wait: "text-warning-text",
  off: "text-ink-muted",
};

/** 2990's delivery photos on the Venture Portal Feed page: the switch, where it stands, and what did not go through. */
export function VpDeliveryPhotosCard() {
  const { data, sending, problem, reload, busy, asking, setAsking, note, turn, resend } = useVpPhotos();
  const state = data ? vpPhotosState(data) : null;
  const saving = busy === "switch";

  return (
    <section aria-label={VP_PHOTOS_TITLE} className="rounded-lg border border-border bg-surface p-4">
      <h2 className="text-sm font-semibold text-ink">{VP_PHOTOS_TITLE}</h2>
      <p className="mt-1 text-xs text-ink-muted">{VP_PHOTOS_ABOUT}</p>
      <div className="mt-3 space-y-2">
        {problem ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-err">Could not read the delivery photos: {problem}</p>
            <Button variant="secondary" className="px-2 py-1 text-xs" onClick={reload}>Try again</Button>
          </div>
        ) : null}
        {!data && !problem ? <p className="text-sm text-ink-muted">Checking</p> : null}
        {state ? <p className={cn("text-sm font-medium", INK[state.tone])}>{state.headline}</p> : null}
        {state?.detail ? <p className="text-xs text-ink-secondary">{state.detail}</p> : null}
        {note ? <p role="status" className={cn("text-sm", INK[note.tone])}>{note.text}</p> : null}

        {data?.canManage && data.on ? (
          <Button variant="danger" disabled={saving} onClick={() => void turn(false)}>{saving ? "Saving" : "Turn off"}</Button>
        ) : null}
        {data?.canManage && !data.on && !asking ? (
          <Button variant="secondary" onClick={() => setAsking(true)}>Turn on</Button>
        ) : null}
        {data?.canManage && !data.on && asking ? (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3">
            <p className="text-xs text-ink">{VP_PHOTOS_ASK}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button variant="primary" disabled={saving} onClick={() => void turn(true)}>{saving ? "Saving" : "Yes, turn on"}</Button>
              <Button variant="secondary" disabled={saving} onClick={() => setAsking(false)}>Keep off</Button>
            </div>
          </div>
        ) : null}

        {data?.summary.notes.map((p) => (
          <div key={p.deliveryId} className={cn("rounded-md border p-3", p.outcome === "failed" ? "border-err/25 bg-err/5" : "border-border bg-canvas")}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm text-ink">{p.doNo}</span>
              {data.canManage && p.outcome !== "retry" ? (
                <Button variant="secondary" className="ml-auto px-2 py-1 text-xs" disabled={busy === `row:${p.deliveryId}`} onClick={() => void resend(p)}>
                  {busy === `row:${p.deliveryId}` ? "Saving" : "Send again"}
                </Button>
              ) : null}
            </div>
            <p className="mt-1 break-words text-xs text-ink-secondary">{vpPhotosProblemLine(p, sending)}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
