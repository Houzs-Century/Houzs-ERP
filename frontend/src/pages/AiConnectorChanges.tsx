import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { History } from "lucide-react";
import { useState } from "react";
import { fmtDateTime } from "../../../shared/src/vendor/shared/format";
import { api } from "../api/client";
import { Badge } from "../components/Badge";
import { cn } from "../lib/utils";
import { fieldText, moduleText, plainText, valueText } from "./aiApprovalWords";

/** One change in the whole-system feed (GET /api/audit-feed), as the server already filtered it for this person. */
export type FeedItem = { id: string; at: string; who: string; author: "person" | "machine"; module: string; kind: string; doc: string; action: string; summary: string; fields: { field: string; from: string; to: string }[] };
type Answer = { window: { since: string; hours: number }; modules: string[]; items: FeedItem[]; own_only?: boolean };

/** The look-back choices. */
export const FEED_WINDOWS = [
  { hours: 24, label: "24 h" },
  { hours: 24 * 7, label: "7 days" },
  { hours: 24 * 30, label: "30 days" },
] as const;

/** "PURCHASE_ORDER" / "hr_employee" as a person reads it. */
export const kindText = (k: string): string => k.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

/**
 * "What changed": who changed what across the ERP, through the person's own module reads (the server filters every
 * row: modules they may not read are left out, sign-in / user / role / connector events are Super Admin only, bank /
 * IC / PIN never shown). The same feed the AI Connector's system_changes tool reads.
 */
export function AiConnectorChanges() {
  const [hours, setHours] = useState<number>(24);
  const [module, setModule] = useState("");
  const [q, setQ] = useState("");
  const params = new URLSearchParams({ hours: String(hours), limit: "100", ...(module ? { module } : {}), ...(q.trim() ? { q: q.trim() } : {}) });
  const feed = useQuery({ queryKey: ["ai-connector", "changes", hours, module, q.trim()], queryFn: ({ signal }) => api.get<Answer>(`/api/audit-feed?${params.toString()}`, { signal }), retry: false, placeholderData: keepPreviousData });
  const modules = Array.isArray(feed.data?.modules) ? feed.data.modules : [];
  const items = Array.isArray(feed.data?.items) ? feed.data.items : [];
  if (!feed.data || (modules.length === 0 && !module)) return null;
  const chip = (on: boolean, label: string, onClick: () => void, key: string) => (
    <button key={key} type="button" aria-pressed={on} onClick={onClick} className={cn("rounded-full border px-3 py-1 text-xs", on ? "border-accent bg-accent/10 text-accent" : "border-border text-ink-secondary")}>
      {label}
    </button>
  );
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface" aria-labelledby="ai-changes-title">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3 sm:px-5">
        <History size={18} className="text-accent" aria-hidden="true" />
        <h2 id="ai-changes-title" className="text-sm font-semibold text-ink">
          What changed
        </h2>
      </div>
      <p className="border-b border-border px-4 py-2 text-xs text-ink-secondary sm:px-5">{feed.data.own_only ? "Only the changes you made yourself." : "Who changed what across the ERP."} The AI Connector answers from this same list.</p>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3 sm:px-5">
        {FEED_WINDOWS.map((w) => chip(hours === w.hours, w.label, () => setHours(w.hours), `h${w.hours}`))}
        <select aria-label="Module" className="rounded-md border border-border bg-surface px-2 py-1 text-xs" value={module} onChange={(e) => setModule(e.target.value)}>
          <option value="">All my modules</option>
          {modules.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <input aria-label="Search changes" className="min-w-[10rem] flex-1 rounded-md border border-border bg-surface px-2 py-1 text-xs" placeholder="Document no., person or action" maxLength={60} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {items.length === 0 ? (
        <p className="px-4 py-4 text-sm text-ink-muted sm:px-5">No changes in this window.</p>
      ) : (
        <ul className="max-h-[32rem] divide-y divide-border overflow-y-auto">
          {items.map((i) => (
            <li key={i.id} className="space-y-1 px-4 py-2.5 sm:px-5">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-ink-muted">{fmtDateTime(i.at)}</span>
                <span className="font-medium text-ink">{i.who}</span>
                <Badge size="xs" caseless>
                  {moduleText(i.module)}
                </Badge>
                <span className="text-ink-secondary">
                  {kindText(i.kind)}
                  {i.doc ? ` ${i.doc}` : ""} · {plainText(i.action.replace(/[_.]/g, " ").toLowerCase())}
                </span>
              </div>
              {i.summary && <p className="text-xs text-ink-secondary">{plainText(i.summary)}</p>}
              {i.fields.length > 0 && (
                <ul className="space-y-0.5 text-xs">
                  {i.fields.map((f) => (
                    <li key={f.field} className="break-words">
                      <span className="text-ink-secondary">{fieldText(f.field)}:</span> <span className="text-ink-muted">{valueText(f.field, f.from)}</span> -&gt; <span className="text-ink">{valueText(f.field, f.to)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
