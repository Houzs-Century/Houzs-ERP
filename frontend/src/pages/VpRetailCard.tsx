import { Button } from "../components/Button";
import { cn } from "../lib/utils";
import type { VpStatus, VpTone } from "../lib/venturePortalFeed";
import { VP_RETAIL_ABOUT, VP_RETAIL_TITLE, useVpRetailSend, vpRetailState } from "../lib/venturePortalRetail";

const INK: Record<VpTone, string> = {
  good: "text-synced",
  bad: "text-err",
  wait: "text-warning-text",
  off: "text-ink-muted",
};

/** 2990's price list on the Venture Portal Feed page. */
export function VpRetailCard({ status, onChanged }: { status: VpStatus; onChanged: () => void }) {
  const { busy, note, send } = useVpRetailSend(onChanged);
  const state = vpRetailState(status);

  return (
    <section className="rounded-lg border border-border bg-surface p-4">
      <h2 className="text-sm font-semibold text-ink">{VP_RETAIL_TITLE}</h2>
      <p className="mt-1 text-xs text-ink-muted">{VP_RETAIL_ABOUT}</p>
      <div className="mt-3 space-y-2">
        <p className={cn("text-sm font-medium", INK[state.tone])}>{state.headline}</p>
        {state.detail ? <p className="text-xs text-ink-secondary">{state.detail}</p> : null}
        {state.technical ? <p className="break-words font-mono text-xs text-ink-muted">{state.technical}</p> : null}
        {note ? <p role="status" className={cn("text-sm", INK[note.tone])}>{note.text}</p> : null}
        {status.canManage ? (
          <Button variant="secondary" disabled={busy || !status.feed.enabled} onClick={() => void send()}>
            {busy ? "Sending" : "Send price list again"}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
