import { useState } from "react";
import { Inbox } from "lucide-react";
import { Button } from "../../components/Button";
import { ListSkeleton } from "../../components/Skeleton";
import { useAuth } from "../../auth/AuthContext";
import { useDialog } from "../../hooks/useDialog";
import { useQuery } from "../../hooks/useQuery";
import { useToast } from "../../hooks/useToast";
import { api } from "../../api/client";
import { cn, formatDate, relativeTime } from "../../lib/utils";
import { writeFailed } from "../../vendor/scm/lib/mutation-error";
import { FailureList } from "./FailureList";
import { StatusPill, type Verdict } from "./JobsPanel";

type QueueRow =
  | {
      name: string;
      label: string;
      ok: true;
      waiting: number;
      failed: number;
      refused: number;
      older: number;
      oldest_waiting_min: number | null;
      last_success_at: string | null;
      closable: boolean;
      listed: boolean;
      verdict: Verdict;
      reason: string;
    }
  | { name: string; label: string; ok: false; error: string };
type OpenItem = { queue: string; what: string; status: "failed" | "refused"; reason: string | null; at: string | null };
type QueuesPayload = {
  ok: boolean;
  error?: string;
  read_at: string;
  failures_from: string;
  queues: QueueRow[];
  items: { ok: true; rows: OpenItem[] } | { ok: false; error: string };
  failed_slip_scans: { ok: true; count_7d: number } | { ok: false; error: string };
};

function fmtAge(min: number | null): string {
  if (min == null) return "—";
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h`;
  return `${Math.round(min / 1440)} d`;
}

const PAYMENTS = "connect_payment_pushes";

export function QueuesPanel() {
  const q = useQuery<QueuesPayload>("/api/admin/health/queues", () => api.get("/api/admin/health/queues"));
  const { can } = useAuth();
  const dialog = useDialog();
  const toast = useToast();
  const [closing, setClosing] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const rows = q.data?.queues ?? [];
  const items = q.data?.items;
  const slips = q.data?.failed_slip_scans;
  const mayClose = can("*");

  async function markDealtWith(r: Extract<QueueRow, { ok: true }>, through: string) {
    const count = r.failed + r.refused + r.older;
    const yes = await dialog.confirm({
      title: "Mark as dealt with",
      message:
        `${r.label}: ${count} not delivered${r.older > 0 ? `, of which ${r.older} older` : ""}. This only takes them off this list. Nothing is sent again and no record is changed. ` +
        (r.name === PAYMENTS
          ? "Do this only after Finance has checked that each payment is on its order."
          : "Do this only after each one has been checked."),
      confirmLabel: "Mark as dealt with",
    });
    if (!yes) return;
    setClosing(r.name);
    try {
      await api.post(`/api/admin/health/queues/${r.name}/close?through=${encodeURIComponent(through)}`);
      toast.success("Marked as dealt with");
      q.reload();
    } catch (e) {
      writeFailed(e);
    } finally {
      setClosing(null);
    }
  }

  return (
    <div className="rounded-lg border border-border bg-surface px-5 py-5 shadow-stone">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
          <Inbox size={13} className="text-accent" />
          Transfers and waiting queues
        </div>
        {slips && (
          <span className="text-[10.5px] text-ink-muted">
            {slips.ok
              ? `Order slips that could not be read, last 7 days: ${slips.count_7d}`
              : `Order slips that could not be read: could not load (${slips.error})`}
          </span>
        )}
      </div>

      {q.loading && !q.data ? (
        <ListSkeleton rows={3} />
      ) : q.error || (q.data && !q.data.ok) ? (
        <div className="py-4 text-center text-[12px] text-ink-muted">
          Could not load queues{q.data?.error ? `: ${q.data.error}` : q.error ? `: ${q.error}` : ""}.
        </div>
      ) : (
        <div className="divide-y divide-border/60">
          {rows.map((r) => (
            <div key={r.name} className="py-2.5 first:pt-0 last:pb-0">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 text-[12.5px] font-semibold text-ink">{r.label}</div>
                {r.ok && <StatusPill verdict={r.verdict} />}
              </div>
              {!r.ok ? (
                <div className="text-[12px] text-err">Could not read: {r.error}</div>
              ) : (
                <>
                  {r.verdict !== "ok" && r.verdict !== "off" && <div className="text-[11.5px] text-ink-secondary">{r.reason}</div>}
                  <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-ink-muted">
                    {r.verdict !== "off" && (
                      <>
                        <span title={r.last_success_at ?? undefined}>
                          Last success: {r.last_success_at ? relativeTime(r.last_success_at) : "not measured"}
                        </span>
                        <span>
                          Waiting: {r.waiting}
                          {r.oldest_waiting_min != null && r.waiting > 0 ? ` (oldest ${fmtAge(r.oldest_waiting_min)})` : ""}
                        </span>
                        <span className={cn(r.failed > 0 && "font-semibold text-ink")}>Failed for good: {r.failed}</span>
                        <span className={cn(r.refused > 0 && "font-semibold text-ink")}>
                          {r.name === PAYMENTS ? "Waiting for Finance" : "Refused"}: {r.refused}
                        </span>
                      </>
                    )}
                    {r.older > 0 && q.data && <span>Older, before {formatDate(q.data.failures_from)}: {r.older}</span>}
                  </div>
                  {r.failed + r.refused + r.older > 0 && (r.listed || (mayClose && r.closable)) && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {r.listed && (
                        <Button variant="secondary" className="h-8 px-3 text-[12px]" aria-expanded={open === r.name}
                          onClick={() => setOpen(open === r.name ? null : r.name)}>
                          {open === r.name ? "Hide list" : "Show list"}
                        </Button>
                      )}
                      {mayClose && r.closable && q.data && (
                        <Button variant="secondary" className="h-8 px-3 text-[12px]" disabled={closing !== null}
                          onClick={() => void markDealtWith(r, q.data!.read_at)}>
                          {closing === r.name ? "Saving…" : "Mark as dealt with"}
                        </Button>
                      )}
                    </div>
                  )}
                  {open === r.name && <FailureList name={r.name} label={r.label} />}
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {items && !items.ok && <div className="mt-4 text-[12px] text-err">Could not load the refused records: {items.error}</div>}
      {items?.ok && items.rows.length > 0 && (
        <div className="mt-4 border-t border-border pt-3">
          <div className="mb-2 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Records the other system did not take</div>
          <ul className="space-y-1.5">
            {items.rows.map((i) => (
              <li key={`${i.queue} ${i.what}`} className="text-[12px] text-ink">
                <span className="font-semibold">{i.what}</span>{" "}
                <span className="text-ink-muted">
                  {i.status === "refused" ? "refused" : "failed"} {relativeTime(i.at)}: {i.reason ?? "no reason given"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
