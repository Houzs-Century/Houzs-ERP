import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { useState } from "react";
import { api } from "../api/client";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { cn } from "../lib/utils";
import { writeFailedAs } from "../vendor/scm/lib/mutation-error";
import { approvalPdf, type ApprovalAttach } from "./aiApprovalPdf";

/** One high-risk AI change on the person's approval list (GET /api/mcp-admin/me/approvals/list). */
export type ApprovalItem = {
  id: string;
  state: "waiting" | "done" | "failed" | "rejected" | "expired";
  title: string;
  module: string;
  tier: "high" | "normal";
  company: string;
  pairs: { field: string; before: string; after: string }[];
  lines: string[];
  createdAt: string;
  expiresAt: string;
  decidedAt: string;
  result: string;
  attach?: ApprovalAttach;
  forOwner?: { id: number; name: string };
  requestedBy?: { name: string; login: string };
  blocked?: string;
  valuesHidden?: boolean;
};

/** The Approvals page filter. Done holds the approved ones the ERP refused too. */
export type ApprovalFilter = "waiting" | "done" | "rejected" | "expired";
export const APPROVAL_FILTERS: { key: ApprovalFilter; label: string }[] = [
  { key: "waiting", label: "Waiting" },
  { key: "done", label: "Done" },
  { key: "rejected", label: "Rejected" },
  { key: "expired", label: "Expired" },
];

type ListAnswer = { items: ApprovalItem[]; counts: Record<ApprovalFilter, number> };
type DecideAnswer = { ok: boolean; done: boolean; message: string };
type BulkAnswer = { results: { id: string; ok: boolean; done: boolean; message: string }[]; done: number; total: number };

/** The inline confirm of a bulk Approve / Reject: how many, and what happens. */
export function bulkText(decision: "approve" | "reject", n: number): string {
  const what = `${n} change${n === 1 ? "" : "s"}`;
  return decision === "approve"
    ? `Approve ${what} at once? They run one after another, as you, each with every check and each logged. One that attaches a PDF stays waiting: approve it on its own.`
    : `Reject ${what}? Nothing will be changed. The AI can propose them again.`;
}

/** One line after a bulk decision: how many went through, and the first reason one did not. */
export function bulkSummary(decision: "approve" | "reject", r: BulkAnswer): string {
  const verb = decision === "approve" ? "Approved and done" : "Rejected";
  const first = r.results.find((x) => !x.ok);
  return `${verb}: ${r.done} of ${r.total}.${first ? ` Not done: ${r.total - r.done}, for example: ${first.message}` : ""}`;
}

const KEY = ["ai-connector", "approvals"] as const;

/** Minutes left before an item is void, never below zero. */
export function minutesLeft(expiresAt: string, now: number): number {
  const t = Date.parse(expiresAt);
  return Number.isNaN(t) ? 0 : Math.max(0, Math.ceil((t - now) / 60_000));
}

/** "18:35" in Malaysia time. */
export function clockText(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(t));
}

/** "45 min" / "3 h 20 min" left. */
export function leftText(expiresAt: string, now: number): string {
  const m = minutesLeft(expiresAt, now);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

const STATE_LABEL: Record<ApprovalItem["state"], { text: string; tone: "accent" | "success" | "error" | "neutral" | "warning" }> = {
  waiting: { text: "Waiting", tone: "warning" },
  done: { text: "Done", tone: "success" },
  failed: { text: "Approved, the ERP refused it", tone: "error" },
  rejected: { text: "Rejected", tone: "neutral" },
  expired: { text: "Expired", tone: "neutral" },
};

/** "17 Dec, 14:05" in the browser's time zone, or "" for no date. */
export function whenText(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : new Date(t).toLocaleString("en-MY", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** The approvals list for one filter and the person's Approve / Reject: shared by the desktop section and the /m page. */
export function useAiApprovals(filter: ApprovalFilter) {
  const qc = useQueryClient();
  const [done, setDone] = useState<string | null>(null);
  const q = useQuery({
    queryKey: [...KEY, filter],
    queryFn: ({ signal }) => api.get<ListAnswer>(`/api/mcp-admin/me/approvals/list?state=${filter}`, { signal }),
    refetchInterval: 15_000,
  });
  const decide = useMutation({
    mutationFn: async ({ id, decision, attach }: { id: string; decision: "approve" | "reject"; attach?: ApprovalAttach }) => {
      const pdfBase64 = decision === "approve" && attach ? await approvalPdf(attach) : undefined;
      const url = `/api/mcp-admin/me/approvals/${encodeURIComponent(id)}/${decision}`;
      return pdfBase64 ? api.post<DecideAnswer>(url, { pdfBase64 }) : api.post<DecideAnswer>(url);
    },
    onSuccess: (r) => setDone(r.message),
    onError: writeFailedAs("That AI change was not decided"),
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const bulk = useMutation({
    mutationFn: ({ ids, decision }: { ids: string[]; decision: "approve" | "reject" }) => api.post<BulkAnswer>("/api/mcp-admin/me/approvals/bulk", { ids, decision }),
    onSuccess: (r, v) => setDone(bulkSummary(v.decision, r)),
    onError: writeFailedAs("Those AI changes were not decided"),
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const items = q.data?.items ?? [];
  const counts = q.data?.counts ?? { waiting: 0, done: 0, rejected: 0, expired: 0 };
  return { q, items, counts, done, decide, bulk };
}

/** The filter chips with their counts. */
export function ApprovalFilters({ value, counts, onChange }: { value: ApprovalFilter; counts: Record<ApprovalFilter, number>; onChange: (f: ApprovalFilter) => void }) {
  return (
    <div role="tablist" aria-label="Show" className="flex flex-wrap gap-1.5">
      {APPROVAL_FILTERS.map((f) => (
        <button
          key={f.key}
          type="button"
          role="tab"
          aria-selected={value === f.key}
          onClick={() => onChange(f.key)}
          className={cn("rounded-full border px-3 py-1 text-xs font-medium", value === f.key ? "border-primary bg-primary text-white" : "border-border bg-surface text-ink-secondary hover:bg-surface-dim")}
        >
          {f.label} ({counts[f.key]})
        </button>
      ))}
    </div>
  );
}

/** Approve all / Reject all over the waiting items shown, each behind an inline confirm. */
export function BulkBar({ ids, busy, onBulk }: { ids: string[]; busy: boolean; onBulk: (decision: "approve" | "reject") => void }) {
  const [asking, setAsking] = useState<"approve" | "reject" | null>(null);
  if (ids.length < 2) return null;
  if (asking)
    return (
      <div role="alertdialog" aria-label="Confirm" className="space-y-2 rounded-lg border border-border bg-surface-dim p-3">
        <p className="text-sm text-ink">{bulkText(asking, ids.length)}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant={asking === "approve" ? "primary" : "danger"}
            disabled={busy}
            onClick={() => {
              onBulk(asking);
              setAsking(null);
            }}
          >
            {asking === "approve" ? `Yes, approve ${ids.length}` : `Yes, reject ${ids.length}`}
          </Button>
          <Button variant="secondary" onClick={() => setAsking(null)}>
            Cancel
          </Button>
        </div>
      </div>
    );
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={busy} onClick={() => setAsking("approve")}>
        Approve all ({ids.length})
      </Button>
      <Button variant="secondary" disabled={busy} onClick={() => setAsking("reject")}>
        Reject all ({ids.length})
      </Button>
    </div>
  );
}

/** One change: title, module / risk / company / state, the before -> after per field, then Approve / Reject while it waits. */
/** Title, badges, the Field / Before / After table and the summary lines of one change. */
export function ApprovalBody({ it }: { it: ApprovalItem }) {
  const st = STATE_LABEL[it.state];
  return (
    <>
      <div className="space-y-1.5">
        <p className="break-words text-sm font-semibold text-ink">{it.title}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={st.tone} size="xs">
            {st.text}
          </Badge>
          {it.tier === "high" && (
            <Badge tone="error" variant="outline" size="xs">
              High-risk
            </Badge>
          )}
          {it.module && (
            <Badge size="xs" caseless>
              {it.module}
            </Badge>
          )}
          {it.forOwner && (
            <Badge tone="accent" size="xs" caseless>
              For {it.forOwner.name}
            </Badge>
          )}
          {it.company && (
            <Badge size="xs" caseless>
              {it.company}
            </Badge>
          )}
        </div>
      </div>
      {it.pairs.length > 0 && (
        <table className="w-full table-fixed border-collapse text-left text-xs">
          <thead>
            <tr className="text-ink-muted">
              <th className="w-1/4 py-1 pr-2 font-medium">Field</th>
              <th className="py-1 pr-2 font-medium">Before</th>
              <th className="py-1 font-medium">After</th>
            </tr>
          </thead>
          <tbody>
            {it.pairs.map((p) => (
              <tr key={p.field} className="border-t border-border align-top">
                <td className="break-words py-1 pr-2 text-ink-secondary">{p.field}</td>
                <td className="whitespace-pre-wrap break-words py-1 pr-2 text-ink-muted">{p.before}</td>
                <td className="whitespace-pre-wrap break-words py-1 font-medium text-ink">{p.after}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {it.blocked && <p className="text-xs text-ink-secondary">You can&apos;t approve this: the ERP requires {it.blocked}, which you don&apos;t hold. Its values are not shown to you. You can still reject it.</p>}
      {it.lines.length > 0 && <pre className="whitespace-pre-wrap break-words font-sans text-xs text-ink-secondary">{it.lines.join("\n")}</pre>}
    </>
  );
}

export function ApprovalCard({ it, busy, onDecide, now }: { it: ApprovalItem; busy: boolean; onDecide: (decision: "approve" | "reject") => void; now: number }) {
  return (
    <div className="space-y-3">
      <ApprovalBody it={it} />
      {it.state === "waiting" ? (
        <>
          {it.requestedBy && (
            <p className="text-xs text-ink-secondary">
              Requested by: {it.requestedBy.name} ({it.requestedBy.login})
            </p>
          )}
          <p className="text-xs text-ink-muted">Expires {clockText(it.expiresAt)} (Malaysia time), in {leftText(it.expiresAt, now)}. Approve runs it once, as you.</p>
          <div className="flex flex-wrap gap-2">
            {!it.blocked && (
              <Button disabled={busy} onClick={() => onDecide("approve")}>
                Approve
              </Button>
            )}
            <Button variant="secondary" disabled={busy} onClick={() => onDecide("reject")}>
              Reject
            </Button>
          </div>
        </>
      ) : (
        <p className="text-xs text-ink-muted">
          Proposed {whenText(it.createdAt)}
          {it.decidedAt ? ` · decided ${whenText(it.decidedAt)}` : ""}
          {it.result ? ` · ${it.result}` : ""}
        </p>
      )}
    </div>
  );
}

const DELEGATED_KEY = [...KEY, "delegated"] as const;

/** The waiting changes of the people who handed their approvals to me, and my Approve / Reject for them. */
export function useDelegatedApprovals() {
  const qc = useQueryClient();
  const [done, setDone] = useState<string | null>(null);
  const q = useQuery({
    queryKey: DELEGATED_KEY,
    queryFn: ({ signal }) => api.get<{ items: ApprovalItem[] }>("/api/mcp-admin/me/approvals/delegated", { signal }),
    refetchInterval: 15_000,
  });
  const decide = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: "approve" | "reject" }) => api.post<DecideAnswer>(`/api/mcp-admin/me/approvals/delegated/${encodeURIComponent(id)}/${decision}`),
    onSuccess: (r) => setDone(r.message),
    onError: writeFailedAs("That change was not decided"),
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  return { q, items: q.data?.items ?? [], done, decide };
}

/** "Waiting for people you approve for": each item tagged with whose it is. Nothing when no one handed over to me. */
export function DelegatedApprovals({ d }: { d: ReturnType<typeof useDelegatedApprovals> }) {
  const { items, done, decide } = d;
  if (items.length === 0 && !done) return null;
  const now = Date.now();
  return (
    <div className="border-t border-border">
      <h3 className="px-4 pt-3 text-xs font-semibold uppercase tracking-wide text-ink-muted sm:px-5">Waiting for people you approve for</h3>
      {done && (
        <p role="status" className="px-4 pt-2 text-sm text-ink sm:px-5">
          {done}
        </p>
      )}
      <ul className="divide-y divide-border">
        {items.map((it) => (
          <li key={it.id} className="px-4 py-3 sm:px-5">
            <ApprovalCard it={it} now={now} busy={decide.isPending} onDecide={(decision) => decide.mutate({ id: it.id, decision })} />
          </li>
        ))}
      </ul>
    </div>
  );
}

const EMPTY: Record<ApprovalFilter, string> = {
  waiting: "Nothing is waiting. A high-risk change the AI proposes waits here for your Approve.",
  done: "No approved changes in the last 30 days.",
  rejected: "No rejected changes in the last 30 days.",
  expired: "Nothing expired in the last 30 days.",
};

/**
 * High-risk AI changes on the signed-in person's approval list (owner decision 2026-12-14): Waiting / Done /
 * Rejected / Expired, each with its before -> after; the person's own Approve click runs a waiting one once.
 */
export function AiApprovals({ focus }: { focus: boolean }) {
  const [filter, setFilter] = useState<ApprovalFilter>("waiting");
  const { q, items, counts, done, decide, bulk } = useAiApprovals(filter);
  const waitingIds = filter === "waiting" ? items.filter((it) => it.state === "waiting").map((it) => it.id) : [];
  const busy = decide.isPending || bulk.isPending;
  const delegated = useDelegatedApprovals();
  const any = counts.waiting + counts.done + counts.rejected + counts.expired + delegated.items.length > 0;
  if (!focus && !any && !done) return null;
  const now = Date.now();
  return (
    <section id="ai-approvals" className="overflow-hidden rounded-xl border border-border bg-surface" aria-labelledby="ai-approvals-title">
      <div className="space-y-3 border-b border-border px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <ShieldAlert size={18} className="text-err" aria-hidden="true" />
          <h2 id="ai-approvals-title" className="text-sm font-semibold text-ink">
            High-risk AI changes waiting for you
          </h2>
        </div>
        <ApprovalFilters value={filter} counts={counts} onChange={setFilter} />
        <BulkBar ids={waitingIds} busy={busy} onBulk={(decision) => bulk.mutate({ ids: waitingIds, decision })} />
      </div>
      {done && (
        <p role="status" className="border-b border-border px-4 py-3 text-sm text-ink sm:px-5">
          {done}
        </p>
      )}
      {q.isError && (
        <p role="alert" className="px-4 py-3 text-sm text-err sm:px-5">
          {q.error instanceof Error ? q.error.message : "The list could not be loaded."}
        </p>
      )}
      {items.length === 0 && !q.isError ? (
        <p className="px-4 py-3 text-sm text-ink-secondary sm:px-5">{q.isLoading ? "Loading..." : EMPTY[filter]}</p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((it) => (
            <li key={it.id} className="px-4 py-3 sm:px-5">
              <ApprovalCard it={it} now={now} busy={busy} onDecide={(decision) => decide.mutate({ id: it.id, decision, attach: it.attach })} />
            </li>
          ))}
        </ul>
      )}
      {filter === "waiting" && <DelegatedApprovals d={delegated} />}
    </section>
  );
}
