import { useState } from "react";
import { MessageSquareWarning } from "lucide-react";
import { api } from "../../api/client";
import { Button } from "../../components/Button";
import { useQuery } from "../../hooks/useQuery";
import { useToast } from "../../hooks/useToast";
import { formatTimestamp } from "../../lib/utils";

type KeptAnswer = { id: string; at: string; why: string; body: { event?: unknown; ref?: unknown; refs?: unknown; delivery_date?: unknown } | null };
type Kept = { waiting: number; failed: KeptAnswer[] };

const KEY = "/api/system-upgrade/held";
const text = (value: unknown): string => (typeof value === "string" ? value : "");

function saysWhat(body: KeptAnswer["body"]): string {
  if (!body) return "This answer could not be read.";
  const event = text(body.event);
  const said = event === "confirm" ? "Customer confirmed" : event === "amend" ? "Customer asked for another date" : `Customer answered ${event}`;
  const date = text(body.delivery_date);
  return `${said}${date ? ` (${date})` : ""}: ${text(body.refs) || text(body.ref)}`;
}

/** Customer answers that arrived during maintenance. Shown only while some still wait or need a person. */
export function KeptAnswersPanel() {
  const q = useQuery<Kept>(KEY, () => api.get(KEY), undefined, { refetchInterval: 60_000 });
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const kept = q.data;
  if (q.error) return <p role="alert" className="text-[12px] text-err">Could not check the customer answers kept during maintenance. {q.error}</p>;
  if (!kept || (kept.waiting === 0 && kept.failed.length === 0)) return null;

  const settle = async (id: string, how: "again" | "settled") => {
    setBusy(id);
    try {
      await api.post(`${KEY}/${encodeURIComponent(id)}/${how}`, {});
      toast.success(how === "again" ? "It will be tried again within 5 minutes" : "Taken off the list");
      q.reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That did not work. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="Customer answers kept during maintenance" className="rounded-lg border border-border bg-surface px-5 py-5 shadow-stone">
      <h3 className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
        <MessageSquareWarning size={13} className="text-accent" />
        Customer answers kept during maintenance
      </h3>
      {kept.waiting > 0 && <p className="text-[12px] text-ink">{kept.waiting} waiting. They go in by themselves, oldest first, after the system opens.</p>}
      {kept.failed.length > 0 && <p className="mt-1 text-[12px] font-semibold text-err">{kept.failed.length} did not go in. Please check the order for each one.</p>}
      <ul>
        {kept.failed.map((item) => (
          <li key={item.id} className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-[12px]">
            <div className="min-w-0">
              <div className="break-words text-ink">{saysWhat(item.body)}</div>
              <div className="text-ink-muted">{formatTimestamp(item.at)}. {item.why}</div>
            </div>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={busy !== null} onClick={() => void settle(item.id, "again")}>Try again</Button>
              <Button variant="secondary" disabled={busy !== null} onClick={() => void settle(item.id, "settled")}>I changed the order myself</Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
