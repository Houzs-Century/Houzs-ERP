import { useState } from "react";
import { Inbox } from "lucide-react";
import { Button } from "../../components/Button";
import { ListSkeleton } from "../../components/Skeleton";
import { useAuth } from "../../auth/AuthContext";
import { useDialog } from "../../hooks/useDialog";
import { useQuery } from "../../hooks/useQuery";
import { useToast } from "../../hooks/useToast";
import { api } from "../../api/client";
import { cn, relativeTime } from "../../lib/utils";
import { writeFailedAs } from "../../vendor/scm/lib/mutation-error";
import { StatusPill, type Verdict } from "./JobsPanel";

const TH = "px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-brand text-ink-muted";
const TD = "px-2 py-1.5 text-[12px] text-ink";

type QueueRow =
  | {
      name: string;
      label: string;
      ok: true;
      waiting: number;
      failed: number;
      refused: number;
      oldest_waiting_min: number | null;
      last_success_at: string | null;
      closable: boolean;
      verdict: Verdict;
      reason: string;
    }
  | { name: string; label: string; ok: false; error: string };
type OpenItem = { queue: string; what: string; status: "failed" | "refused"; reason: string | null; at: string | null };
type QueuesPayload = {
  ok: boolean;
  error?: string;
  read_at: string;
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
  const rows = q.data?.queues ?? [];
  const items = q.data?.items;
  const slips = q.data?.failed_slip_scans;
  const mayClose = can("*");

  async function markDealtWith(r: Extract<QueueRow, { ok: true }>, through: string) {
    const count = r.failed + r.refused;
    const yes = await dialog.confirm({
      title: "Mark as dealt with",
      message:
        `${r.label}: ${count} not delivered. This only takes them off this list. Nothing is sent again and no record is changed. ` +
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
      writeFailedAs("Could not mark these as dealt with")(e);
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
          <span className={cn("text-[10.5px]", slips.ok && slips.count_7d > 0 ? "text-err" : "text-ink-muted")}>
            {slips.ok
              ? `Failed order-slip scans, 7 days: ${slips.count_7d}`
              : `Failed order-slip scans: could not load (${slips.error})`}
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
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-border">
              <tr>
                <th className={TH}>Transfer</th>
                <th className={TH}>Status</th>
                <th className={TH}>Last success</th>
                <th className={TH}>Waiting</th>
                <th className={TH}>Oldest waiting</th>
                <th className={TH}>Failed for good</th>
                <th className={TH}>Refused</th>
                {mayClose && <th className={TH} />}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name} className="border-b border-border/60 last:border-0">
                  <td className={TD}>{r.label}</td>
                  {r.ok ? (
                    <>
                      <td className={TD}>
                        <StatusPill verdict={r.verdict} title={r.reason} />
                      </td>
                      <td className={cn(TD, "text-ink-muted")} title={r.last_success_at ?? undefined}>
                        {r.last_success_at ? relativeTime(r.last_success_at) : "Not measured"}
                      </td>
                      <td className={TD}>{r.waiting}</td>
                      <td className={TD}>{fmtAge(r.oldest_waiting_min)}</td>
                      <td className={cn(TD, r.failed > 0 && "font-semibold text-err")}>{r.failed}</td>
                      <td className={cn(TD, r.refused > 0 && "font-semibold text-err")}>{r.refused}</td>
                      {mayClose && (
                        <td className={cn(TD, "text-right")}>
                          {r.closable && r.failed + r.refused > 0 && q.data && (
                            <Button
                              variant="secondary"
                              disabled={closing !== null}
                              onClick={() => void markDealtWith(r, q.data!.read_at)}
                            >
                              {closing === r.name ? "Saving…" : "Mark as dealt with"}
                            </Button>
                          )}
                        </td>
                      )}
                    </>
                  ) : (
                    <td className={cn(TD, "text-err")} colSpan={mayClose ? 7 : 6}>
                      Could not read: {r.error}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {items && !items.ok && <div className="mt-4 text-[12px] text-err">Could not load the refused records: {items.error}</div>}
      {items?.ok && items.rows.length > 0 && (
        <div className="mt-4 border-t border-border pt-3">
          <div className="mb-2 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Not taken by the other system</div>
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
