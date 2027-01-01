import { useId, useState } from "react";
import { MessageSquareWarning } from "lucide-react";
import { api } from "../../api/client";
import { useQuery } from "../../hooks/useQuery";
import { useToast } from "../../hooks/useToast";
import { cn, formatDateTime } from "../../lib/utils";
import { Button } from "../Button";

type KeptAnswer = {
  id: string;
  at: string;
  why: string;
  event: string | null;
  what?: string;
  file?: boolean;
  retry: boolean;
  orders: string[];
  details: { label: string; value: string }[];
  newer: boolean;
};

const KINDS = {
  orders: {
    key: "/api/scm/kept-answers", name: "customer answers", one: "1 customer answer needs you", many: "customer answers need you",
    none: "No order found for this answer", mine: "I changed the order myself",
  },
  cases: {
    key: "/api/system-upgrade/service-calls", name: "service case messages", one: "1 service case message needs you", many: "service case messages need you",
    none: "No service case yet", mine: "I entered it myself",
  },
} as const;
const ASK_EVERY_MS = 5 * 60_000;
const SAID: Partial<Record<string, string>> = {
  confirm: "Customer confirmed the delivery date",
  amend: "Customer asked for another date",
  property: "Customer told us about the house",
  eastmy_ack: "Customer gave the receiver's details",
  sheet: "Changed in the Delivery sheet",
};

/** What arrived from outside during maintenance and did not go in by itself. Takes no room when there is nothing. */
export function KeptAnswersPanel({ kind, className }: { kind: keyof typeof KINDS; className?: string }) {
  const { key: KEY, ...words } = KINDS[kind];
  const q = useQuery<{ rows: KeptAnswer[] }>(KEY, () => api.get(KEY), undefined, { refetchInterval: ASK_EVERY_MS });
  const toast = useToast();
  const list = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const rows = q.data?.rows ?? [];
  if (q.error) return <p role="alert" className={cn("text-[12px] text-err", className)}>Could not check the {words.name} kept during maintenance. {q.error}</p>;
  if (rows.length === 0) return null;

  const settle = async (id: string, how: "again" | "settled") => {
    setBusy(id);
    try {
      await api.post(`${KEY}/${encodeURIComponent(id)}/${how}`, {});
      toast.success(how === "again" ? "The system puts it in within 5 minutes." : "Taken off the list.");
      q.reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That did not work. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  const openFile = async (id: string) => {
    const tab = window.open("", "_blank");
    try {
      const url = await api.fetchBlobUrl(`${KEY}/${encodeURIComponent(id)}/file`);
      if (tab) tab.location.href = url;
      else window.location.href = url;
    } catch (e) {
      tab?.close();
      toast.error(e instanceof Error ? e.message : "The file could not be opened. Please try again.");
    }
  };

  return (
    <section aria-label={`Kept ${words.name} that need you`} className={cn("rounded-lg border border-warning-text/30 bg-warning-bg px-4 py-3 text-[13px] text-ink", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 font-semibold text-warning-text">
          <MessageSquareWarning size={16} className="shrink-0" />
          {rows.length === 1 ? words.one : `${rows.length} ${words.many}`}
        </div>
        <Button variant="secondary" aria-expanded={open} aria-controls={list} onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"}</Button>
      </div>
      {open && (
        <ul id={list}>
          {rows.map((row) => (
            <li key={row.id} className="mt-3 border-t border-warning-text/20 pt-3">
              <div className="break-words font-semibold">{row.orders.length > 0 ? row.orders.join(", ") : words.none}</div>
              <div>{row.what ?? SAID[row.event ?? ""] ?? "The customer's answer could not be read"}, {formatDateTime(row.at)}</div>
              {row.details.map((d) => <div key={d.label} className="break-words"><span className="text-ink-secondary">{d.label}:</span> {d.value}</div>)}
              <div className="mt-1 text-ink-secondary">{row.newer ? "The customer answered again later, so this one is no longer needed." : row.why}</div>
              <div className="mt-2 flex flex-wrap gap-2">
                {row.newer ? (
                  <Button variant="secondary" disabled={busy !== null} onClick={() => void settle(row.id, "settled")}>Take off the list</Button>
                ) : (
                  <>
                    {row.file && <Button variant="secondary" onClick={() => void openFile(row.id)}>Open the file</Button>}
                    {row.retry && <Button variant="secondary" disabled={busy !== null} onClick={() => void settle(row.id, "again")}>Try again</Button>}
                    <Button variant="secondary" disabled={busy !== null} onClick={() => void settle(row.id, "settled")}>{words.mine}</Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
