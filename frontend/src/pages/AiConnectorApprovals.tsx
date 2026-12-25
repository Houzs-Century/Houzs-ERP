import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { api } from "../api/client";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { cn } from "../lib/utils";
import { fmtDateTime } from "../../../shared/src/vendor/shared/format";
import { downloadBulkExcel } from "./aiApprovalExcel";
import type { ApprovalAttach } from "./aiApprovalPdf";
import { modulesOf, PAGE_SIZE, selectableIds, selectAllState, toggleOne } from "./aiApprovalSelect";
import { ApprovalOrders, ordersLine, type SittingOrder } from "./ApprovalOrders";
import { ApprovalPhoto, type ApprovalFile } from "./ApprovalPhoto";
import { fieldText, moduleText, noteLines, outcomeBadge, plainText, resultText, valueText } from "./aiApprovalWords";
import { noteFor, useAiApprovalRun, type AiApprovalRun } from "./useAiApprovalRun";

/** One high-risk AI change on the person's approval list (GET /api/mcp-admin/me/approvals/list). */
export type ApprovalItem = {
  id: string;
  state: "waiting" | "running" | "stopped" | "done" | "failed" | "check" | "rejected" | "expired";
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
  file?: ApprovalFile;
  typed?: { key: string; label: string; rule: string };
  forOwner?: { id: number; name: string };
  requestedBy?: { name: string; login: string };
  blocked?: string;
  valuesHidden?: boolean;
  bulk?: { total: number; done: number; failed: number; uncertain: number; left: number; job?: boolean; rows: { row: number; ok: boolean; text: string }[] };
  orders?: SittingOrder[];
  canContinue?: boolean;
  canRetry?: boolean;
  retriedAs?: string;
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

/** The inline confirm of a bulk Approve / Reject: how many, and what happens. */
export function bulkText(decision: "approve" | "reject", n: number): string {
  const what = `${n} change${n === 1 ? "" : "s"}`;
  return decision === "approve"
    ? `Approve ${what} at once? They run one after another, as you, each with every check and each logged. One that attaches a PDF, or where you type a password or PIN, stays waiting: approve it on its own.`
    : `Reject ${what}? Nothing will be changed. The AI can propose them again.`;
}

const KEY = ["ai-connector", "approvals"] as const;

/** Minutes left before an item is void, never below zero. */
export function minutesLeft(expiresAt: string, now: number): number {
  const t = Date.parse(expiresAt);
  return Number.isNaN(t) ? 0 : Math.max(0, Math.ceil((t - now) / 60_000));
}

/** "45 min" / "3 h 20 min" left. */
export function leftText(expiresAt: string, now: number): string {
  const m = minutesLeft(expiresAt, now);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

const STATE_LABEL: Record<ApprovalItem["state"], { text: string; tone: "accent" | "success" | "error" | "neutral" | "warning" }> = {
  waiting: { text: "Waiting", tone: "warning" },
  running: { text: "Running", tone: "accent" },
  stopped: { text: "Stopped part way", tone: "error" },
  done: { text: "Done", tone: "success" },
  failed: { text: "Approved, but not done", tone: "error" },
  check: { text: "Not known, check in the ERP", tone: "error" },
  rejected: { text: "Rejected", tone: "neutral" },
  expired: { text: "Expired", tone: "neutral" },
};

/** "17 Dec, 14:05" in the browser's time zone, or "" for no date. */
export function whenText(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : new Date(t).toLocaleString("en-MY", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** The approvals list for one filter: shared by the desktop section and the /m page. */
export function useAiApprovals(filter: ApprovalFilter) {
  const q = useQuery({
    queryKey: [...KEY, filter],
    queryFn: ({ signal }) => api.get<ListAnswer>(`/api/mcp-admin/me/approvals/list?state=${filter}`, { signal }),
    refetchInterval: 15_000,
  });
  return { q, items: q.data?.items ?? [], counts: q.data?.counts ?? { waiting: 0, done: 0, rejected: 0, expired: 0 } };
}

/** What of the list is on screen: the module picked, the ticks, and 50 at a time. A tick on a change that left the list no longer counts. */
export function useApprovalView(items: ApprovalItem[]) {
  const [module, setModule] = useState("");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [limit, setLimit] = useState(PAGE_SIZE);
  const modules = modulesOf(items);
  const picked = modules.some((m) => m.module === module) ? module : "";
  const inModule = picked ? items.filter((it) => it.module === picked) : items;
  const selectable = selectableIds(inModule);
  const ids = new Set(selectable);
  const selected = selectable.filter((id) => ticked.has(id));
  const target = inModule.filter((it) => (selected.length ? selected.includes(it.id) : ids.has(it.id)));
  return {
    modules,
    module: picked,
    setModule: (m: string) => {
      setModule(m);
      setLimit(PAGE_SIZE);
    },
    shown: inModule.slice(0, limit),
    hidden: Math.max(0, inModule.length - limit),
    showMore: () => setLimit((n) => n + PAGE_SIZE),
    canTick: (id: string) => selectable.length > 1 && ids.has(id),
    isTicked: (id: string) => ticked.has(id),
    toggle: (id: string) => setTicked((t) => toggleOne(t, id)),
    allState: selectAllState(ticked, selectable),
    toggleAll: () => setTicked(selected.length === selectable.length ? new Set() : new Set(selectable)),
    clear: () => setTicked(new Set()),
    selectable,
    selected,
    target,
    retryable: inModule.filter((it) => it.canRetry),
  };
}

export type ApprovalListView = ReturnType<typeof useApprovalView>;

/** Up to this many changes, each opens with its details showing. */
export const OPEN_UP_TO = 3;
/** Before -> after lines shown before "Show all". */
export const PAIRS_SHOWN = 40;

/** What one part of a change is called to the person: a job has steps, a bulk change has rows. */
export const partWord = (it: ApprovalItem): "step" | "row" => (it.bulk?.job ? "step" : "row");

/** Changes a closed card names one by one: a person approves from there, so what they approve is on it. */
export const FACTS_SHOWN = 5;
/** What stands for the old value where the change opens a record. */
export const NEW_RECORD = "(new record)";

/** What a change does, for the closed card: one line per field, old value first when there was one. */
export function summaryLines(it: ApprovalItem): string[] {
  if (it.orders) return [ordersLine(it.orders)];
  if (it.bulk) {
    const b = it.bulk;
    const part = partWord(it);
    if (it.state === "waiting" || it.state === "rejected" || it.state === "expired") return [`${b.total} ${part}s`];
    const parts = [`${b.done} of ${b.total} ${part}s done`, b.failed && `${b.failed} refused`, b.uncertain && `${b.uncertain} to check in the ERP`, b.left && `${b.left} not ${b.job ? "attempted" : "run"}`];
    return [parts.filter(Boolean).join(", ")];
  }
  const facts = it.pairs.slice(0, FACTS_SHOWN).map((p) => `${fieldText(p.field)}: ${p.before === NEW_RECORD ? "" : `${valueText(p.field, p.before)} \u2192 `}${valueText(p.field, p.after)}`);
  const more = it.pairs.length - facts.length;
  return more > 0 ? [...facts, `and ${more} more: open to see ${more === 1 ? "it" : "them"}`] : facts;
}

/** The rows of a bulk change, or the steps of a job, that did not go through, or went through only in part, as lines. */
export const rowProblems = (it: ApprovalItem): string[] => {
  if (it.orders) return [];
  const Part = partWord(it) === "step" ? "Step" : "Row";
  return (it.bulk?.rows ?? []).filter((r) => !r.ok || r.text.startsWith("Partly done") || r.text.includes("Please check: ")).map((r) => `${Part} ${r.row}: ${plainText(r.text)}`);
};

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

/** A select box over the modules in the list; nothing when there is only one. */
export function ModuleFilter({ view, className }: { view: ApprovalListView; className?: string }) {
  if (view.modules.length < 2) return null;
  return (
    <select aria-label="Module" value={view.module} onChange={(e) => view.setModule(e.target.value)} className={className ?? "h-9 rounded-md border border-border bg-surface px-2 text-[13px] text-ink"}>
      <option value="">All modules</option>
      {view.modules.map((m) => (
        <option key={m.module} value={m.module}>
          {moduleText(m.module)} ({m.count})
        </option>
      ))}
    </select>
  );
}

/** Select all, then Approve / Reject over the ticked changes (all of them when none is ticked), behind an inline confirm. */
export function BulkBar({ view, run }: { view: ApprovalListView; run: AiApprovalRun }) {
  const [asking, setAsking] = useState<"approve" | "reject" | null>(null);
  if (view.selectable.length < 2) return null;
  const n = view.target.length;
  const which = view.selected.length ? "selected" : "all";
  if (asking)
    return (
      <div role="alertdialog" aria-label="Confirm" className="space-y-2 rounded-lg border border-border bg-surface-dim p-3">
        <p className="text-sm text-ink">{bulkText(asking, n)}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant={asking === "approve" ? "primary" : "danger"}
            disabled={run.busy}
            onClick={() => {
              void run.decideMany(view.target, asking);
              view.clear();
              setAsking(null);
            }}
          >
            {asking === "approve" ? `Yes, approve ${n}` : `Yes, reject ${n}`}
          </Button>
          <Button variant="secondary" onClick={() => setAsking(null)}>
            Cancel
          </Button>
        </div>
      </div>
    );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="mr-1 inline-flex items-center gap-2 text-[13px] text-ink">
        <input
          type="checkbox"
          className="accent-accent"
          checked={view.allState === "all"}
          ref={(el) => {
            if (el) el.indeterminate = view.allState === "some";
          }}
          onChange={view.toggleAll}
        />
        Select all
      </label>
      <Button variant="secondary" disabled={run.busy} onClick={() => setAsking("approve")}>
        Approve {which} ({n})
      </Button>
      <Button variant="secondary" disabled={run.busy} onClick={() => setAsking("reject")}>
        Reject {which} ({n})
      </Button>
    </div>
  );
}

/** What is running now, with a bar when it is known how far, then how it ended with each change that did not go through. */
export function RunStatus({ run }: { run: AiApprovalRun }) {
  const { working, outcome } = run;
  if (working)
    return (
      <div role="status" className="space-y-2 border-b border-border bg-surface-dim px-4 py-3 sm:px-5">
        <p className="text-sm text-ink">{working.text}</p>
        <div
          role="progressbar"
          aria-label="Progress"
          aria-valuemin={0}
          aria-valuemax={working.total}
          aria-valuenow={working.total ? working.done : undefined}
          className="h-1.5 overflow-hidden rounded-full bg-border"
        >
          <div className={cn("h-full rounded-full bg-primary", !working.total && "w-1/3 animate-pulse")} style={working.total ? { width: `${Math.round(((working.done ?? 0) / working.total) * 100)}%` } : undefined} />
        </div>
      </div>
    );
  if (!outcome) return null;
  return (
    <div role={outcome.ok ? "status" : "alert"} className="space-y-1 border-b border-border px-4 py-3 sm:px-5">
      <p className={cn("whitespace-pre-wrap break-words text-sm", outcome.ok ? "text-ink" : "text-err")}>{plainText(outcome.text)}</p>
      {outcome.failed.length > 0 && (
        <ul className="max-h-48 space-y-1 overflow-y-auto text-xs text-ink-secondary">
          {outcome.failed.map((f, i) => (
            <li key={i} className="break-words">
              <span className="font-medium text-ink">{plainText(f.title)}</span>: {plainText(f.message)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PairsTable({ it }: { it: ApprovalItem }) {
  const [all, setAll] = useState(false);
  const pairs = all ? it.pairs : it.pairs.slice(0, PAIRS_SHOWN);
  return (
    <>
      <table className="w-full table-fixed border-collapse text-left text-xs">
        <thead>
          <tr className="text-ink-muted">
            <th className="w-1/4 py-1 pr-2 font-medium">Field</th>
            <th className="py-1 pr-2 font-medium">Before</th>
            <th className="py-1 font-medium">After</th>
          </tr>
        </thead>
        <tbody>
          {pairs.map((p, i) => (
            <tr key={i} className="border-t border-border align-top">
              <td className="break-words py-1 pr-2 text-ink-secondary">{fieldText(p.field)}</td>
              <td className="whitespace-pre-wrap break-words py-1 pr-2 text-ink-muted">{valueText(p.field, p.before)}</td>
              <td className="whitespace-pre-wrap break-words py-1 font-medium text-ink">{valueText(p.field, p.after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {pairs.length < it.pairs.length && (
        <button type="button" className="text-xs font-medium text-accent hover:underline" onClick={() => setAll(true)}>
          Show all {it.pairs.length} changes
        </button>
      )}
    </>
  );
}

/** One change: title, badges and a one-line summary; a click opens the Before / After table, the rows of a bulk change and the notes. */
export function ApprovalBody({ it, startOpen = true }: { it: ApprovalItem; startOpen?: boolean }) {
  const [clicked, setClicked] = useState<boolean | null>(null);
  const open = clicked ?? startOpen;
  const badge = outcomeBadge(it.state, it.result);
  const st = badge ? { text: badge, tone: badge === "Approved, but not done" ? ("error" as const) : ("warning" as const) } : STATE_LABEL[it.state];
  const Chevron = open ? ChevronDown : ChevronRight;
  const problems = rowProblems(it);
  const lines = summaryLines(it);
  const notes = noteLines(it.lines, it.company);
  return (
    <>
      <div className="space-y-1.5">
        <button type="button" aria-expanded={open} onClick={() => setClicked(!open)} className="flex w-full items-start gap-1.5 text-left">
          <Chevron size={16} className="mt-0.5 shrink-0 text-ink-muted" aria-hidden="true" />
          <span className="min-w-0 break-words text-sm font-semibold text-ink">{plainText(it.title)}</span>
        </button>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={st.tone} size="xs">
            {st.text}
          </Badge>
          {it.tier === "high" && (
            <Badge tone="error" variant="outline" size="xs">
              High-risk
            </Badge>
          )}
          {it.bulk?.job && (
            <Badge tone="accent" variant="outline" size="xs" caseless>
              One piece of work, {it.bulk.total} step{it.bulk.total === 1 ? "" : "s"}
            </Badge>
          )}
          {it.module && (
            <Badge size="xs" caseless>
              {moduleText(it.module)}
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
        {(!open || it.bulk) &&
          lines.map((l, i) => (
            <p key={i} className="line-clamp-3 break-words text-[13px] text-ink">
              {l}
            </p>
          ))}
      </div>
      {it.blocked && <p className="text-xs text-ink-secondary">You can&apos;t approve this: it needs {it.blocked}, which you don&apos;t have. Its values are not shown to you. You can still reject it.</p>}
      {open && (
        <>
          {it.file && <ApprovalPhoto it={it} />}
          {it.orders ? <ApprovalOrders orders={it.orders} /> : it.pairs.length > 0 && <PairsTable it={it} />}
          {problems.length > 0 && <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words font-sans text-xs text-err">{problems.join("\n")}</pre>}
          {notes.length > 0 && <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words font-sans text-xs text-ink-secondary">{notes.join("\n")}</pre>}
        </>
      )}
    </>
  );
}

function MoreActions({ it, run }: { it: ApprovalItem; run: AiApprovalRun }) {
  const own = !it.forOwner;
  return (
    <>
      {own && it.canContinue && (
        <Button disabled={run.busy} onClick={() => void run.resume(it.id)}>
          Continue ({it.bulk?.left ?? 0} left)
        </Button>
      )}
      {own && it.canRetry && (
        <Button variant="secondary" disabled={run.busy} onClick={() => void run.retry([it])}>
          Retry
        </Button>
      )}
      {it.bulk && it.pairs.length > 0 && (
        <Button variant="secondary" onClick={() => void downloadBulkExcel(it)}>
          Download Excel
        </Button>
      )}
    </>
  );
}

/** One change on the person's list: its tick box, body, then what they can do with it. */
export function ApprovalCard({ it, run, now, startOpen, tick }: { it: ApprovalItem; run: AiApprovalRun; now: number; startOpen: boolean; tick?: { on: boolean; toggle: () => void } }) {
  const note = noteFor(run, it.id);
  const result = resultText(it.result, it.state === "done");
  const [typed, setTyped] = useState("");
  const typedOk = !it.typed || new RegExp(it.typed.rule).test(typed);
  return (
    <div className="flex gap-3">
      {tick && <input type="checkbox" aria-label={`Select ${it.title}`} className="mt-1 shrink-0 self-start accent-accent" checked={tick.on} onChange={tick.toggle} />}
      <div className="min-w-0 flex-1 space-y-2">
        <ApprovalBody it={it} startOpen={startOpen} />
        {it.state === "waiting" ? (
          <>
            {it.requestedBy && (
              <p className="text-xs text-ink-secondary">
                Requested by: {it.requestedBy.name} ({it.requestedBy.login})
              </p>
            )}
            <p className="text-xs text-ink-muted">Expires {fmtDateTime(it.expiresAt)}, in {leftText(it.expiresAt, now)}. Approve runs it once, as you.</p>
            {it.typed && (
              <label className="block max-w-xs space-y-1">
                <span className="text-xs font-medium text-ink">{it.typed.label}, typed by you</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  className="w-full rounded border border-line bg-surface px-2 py-1 text-sm text-ink"
                />
                <span className="block text-xs text-ink-muted">The AI never sees it and the ERP never keeps it here: it goes straight to the change you are approving.</span>
              </label>
            )}
          </>
        ) : (
          <p className="text-xs text-ink-muted">
            Proposed {whenText(it.createdAt)}
            {it.decidedAt ? ` · decided ${whenText(it.decidedAt)}` : ""}
            {result ? ` · ${result}` : ""}
            {it.retriedAs ? " · sent again as a new change" : ""}
          </p>
        )}
        {note && <p className={cn("whitespace-pre-wrap break-words text-xs font-medium", run.working ? "text-ink" : "text-err")}>{plainText(note)}</p>}
        <div className="flex flex-wrap gap-2 empty:hidden">
          {it.state === "waiting" && !it.blocked && (
            <Button disabled={run.busy || !typedOk} onClick={() => void run.decide(it, "approve", typed || undefined)}>
              Approve
            </Button>
          )}
          {it.state === "waiting" && (
            <Button variant="secondary" disabled={run.busy} onClick={() => void run.decide(it, "reject")}>
              Reject
            </Button>
          )}
          <MoreActions it={it} run={run} />
        </div>
      </div>
    </div>
  );
}

const DELEGATED_KEY = [...KEY, "delegated"] as const;

/** The waiting changes of the people who handed their approvals to me. */
export function useDelegatedApprovals() {
  const q = useQuery({
    queryKey: DELEGATED_KEY,
    queryFn: ({ signal }) => api.get<{ items: ApprovalItem[] }>("/api/mcp-admin/me/approvals/delegated", { signal }),
    refetchInterval: 15_000,
  });
  return { q, items: q.data?.items ?? [] };
}

/** "Waiting for people you approve for": each item tagged with whose it is. Nothing when no one handed over to me. */
export function DelegatedApprovals({ items, run }: { items: ApprovalItem[]; run: AiApprovalRun }) {
  if (items.length === 0) return null;
  const now = Date.now();
  return (
    <div className="border-t border-border">
      <h3 className="px-4 pt-3 text-xs font-semibold uppercase tracking-wide text-ink-muted sm:px-5">Waiting for people you approve for</h3>
      <ul className="divide-y divide-border">
        {items.map((it) => (
          <li key={it.id} className="px-4 py-3 sm:px-5">
            <ApprovalCard it={it} run={run} now={now} startOpen={items.length <= OPEN_UP_TO} />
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
  const { q, items, counts } = useAiApprovals(filter);
  const view = useApprovalView(items);
  const run = useAiApprovalRun();
  const delegated = useDelegatedApprovals();
  const any = counts.waiting + counts.done + counts.rejected + counts.expired + delegated.items.length > 0;
  if (!focus && !any && !run.outcome && !run.busy) return null;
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
        <div className="flex flex-wrap items-center gap-2">
          <ApprovalFilters
            value={filter}
            counts={counts}
            onChange={(f) => {
              setFilter(f);
              view.clear();
            }}
          />
          <ModuleFilter view={view} />
        </div>
        {filter === "waiting" && <BulkBar view={view} run={run} />}
        {filter === "expired" && view.retryable.length > 1 && (
          <Button variant="secondary" disabled={run.busy} onClick={() => void run.retry(view.retryable)}>
            Retry all ({view.retryable.length})
          </Button>
        )}
      </div>
      <RunStatus run={run} />
      {q.isError && (
        <p role="alert" className="px-4 py-3 text-sm text-err sm:px-5">
          {q.error instanceof Error ? q.error.message : "The list could not be loaded."}
        </p>
      )}
      {items.length === 0 && !q.isError ? (
        <p className="px-4 py-3 text-sm text-ink-secondary sm:px-5">{q.isLoading ? "Loading..." : EMPTY[filter]}</p>
      ) : (
        <ul className="divide-y divide-border">
          {view.shown.map((it) => (
            <li key={it.id} className="px-4 py-3 sm:px-5">
              <ApprovalCard
                it={it}
                run={run}
                now={now}
                startOpen={items.length <= OPEN_UP_TO}
                tick={view.canTick(it.id) ? { on: view.isTicked(it.id), toggle: () => view.toggle(it.id) } : undefined}
              />
            </li>
          ))}
        </ul>
      )}
      {view.hidden > 0 && (
        <div className="border-t border-border px-4 py-3 sm:px-5">
          <Button variant="secondary" onClick={view.showMore}>
            Show more ({view.hidden} left)
          </Button>
        </div>
      )}
      {filter === "waiting" && <DelegatedApprovals items={delegated.items} run={run} />}
    </section>
  );
}
