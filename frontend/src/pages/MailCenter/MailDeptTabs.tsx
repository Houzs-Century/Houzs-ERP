import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { Building2, LayoutGrid } from "lucide-react";
import { api } from "../../api/client";
import { useQuery } from "../../hooks/useQuery";
import { cn } from "../../lib/utils";
import {
  ALL_TAB,
  OVERVIEW_TAB,
  deptTabs,
  resolveDeptTab,
  showsAllTab,
  waitingAge,
  type DeptSummary,
  type DeptTab,
  type TabMailbox,
} from "./mail-dept-tabs";

const SUMMARY_URL = "/api/mail-center/dept-summary";
const SUMMARY_REFRESH_MS = 60_000;

/** The per-mailbox figures behind the tabs and the overview, refreshed every minute. */
export function useDeptSummary() {
  return useQuery<DeptSummary>(SUMMARY_URL, (signal) => api.get<DeptSummary>(SUMMARY_URL, { signal }), [], {
    keepPreviousData: true,
    refetchInterval: SUMMARY_REFRESH_MS,
  });
}

/** The tabs for these mailboxes plus the figures; shared by the desktop page and the mobile screen. */
export function useDeptTabs<M extends TabMailbox>(mailboxes: readonly M[]) {
  const summary = useDeptSummary();
  const tabs = useMemo(() => deptTabs(mailboxes, summary.data?.mailboxes ?? []), [mailboxes, summary.data]);
  return {
    tabs,
    companyScope: summary.data?.companyScope ?? false,
    myDepartmentIds: summary.data?.myDepartmentIds ?? [],
    summaryError: summary.error,
    reloadSummary: summary.reload,
  };
}

/** The selected tab lives in `?dept=`; an unknown or missing value shows the default tab. */
export function useDeptTabParam(tabs: readonly DeptTab[], companyScope: boolean, myDepartmentIds: readonly number[]) {
  const [params, setParams] = useSearchParams();
  const raw = params.get("dept");
  const current = resolveDeptTab(raw, tabs, companyScope, myDepartmentIds);
  const select = useCallback(
    (id: string) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("dept", id);
          return next;
        },
        { replace: false },
      );
    },
    [setParams],
  );
  return [current, select] as const;
}

function Badge({ n, on }: { n: number; on: boolean }) {
  if (n <= 0) return null;
  return (
    <span className={cn("rounded-full px-1.5 py-0.5 text-[10px] font-semibold", on ? "bg-primary/20 text-primary-ink" : "bg-surface-dim text-ink-muted")}>
      {n}
    </span>
  );
}

function TabButton({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      onClick={onClick}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition",
        on ? "border-primary font-semibold text-primary-ink" : "border-transparent text-ink-muted hover:text-ink",
      )}
    >
      {children}
    </button>
  );
}

/** Desktop: department tabs across the top of the mail list. */
export function DeptTabStrip({
  tabs,
  current,
  companyScope,
  onSelect,
}: {
  tabs: readonly DeptTab[];
  current: string;
  companyScope: boolean;
  onSelect: (id: string) => void;
}) {
  if (tabs.length === 0) return null;
  const totalUnread = tabs.reduce((n, t) => n + t.unread, 0);
  return (
    <div role="tablist" aria-label="Departments" className="flex items-center gap-1 overflow-x-auto border-b border-border/60 px-2">
      {companyScope && (
        <TabButton on={current === OVERVIEW_TAB} onClick={() => onSelect(OVERVIEW_TAB)}>
          <LayoutGrid className="h-3.5 w-3.5" />
          Overview
        </TabButton>
      )}
      {showsAllTab(tabs) && (
        <TabButton on={current === ALL_TAB} onClick={() => onSelect(ALL_TAB)}>
          All
          <Badge n={totalUnread} on={current === ALL_TAB} />
        </TabButton>
      )}
      {tabs.map((t) => (
        <TabButton key={t.id} on={current === t.id} onClick={() => onSelect(t.id)}>
          {t.name}
          <Badge n={t.unread} on={current === t.id} />
        </TabButton>
      ))}
    </div>
  );
}

/** Management overview: one card per department; a card opens that department's tab. */
export function DeptOverview({
  tabs,
  now,
  error,
  onOpen,
}: {
  tabs: readonly DeptTab[];
  now: number;
  error: string | null;
  onOpen: (id: string) => void;
}) {
  return (
    <div className="p-4">
      {error && <p className="mb-3 text-sm text-red-600">Couldn&apos;t load the department figures. {error}</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {tabs.map((t) => {
          const age = waitingAge(t.oldestUnansweredAt, now);
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onOpen(t.id)}
              className="rounded-lg border border-border bg-surface p-4 text-left transition hover:border-primary/60 hover:bg-surface-dim/40"
            >
              <div className="mb-3 flex items-center gap-2">
                <Building2 className="h-4 w-4 text-ink-muted" />
                <span className="truncate font-semibold text-ink">{t.name}</span>
                <span className="ml-auto text-[11px] text-ink-muted">
                  {t.mailboxes.length} {t.mailboxes.length === 1 ? "mailbox" : "mailboxes"}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 text-center">
                <Figure label="Unread" value={String(t.unread)} strong={t.unread > 0} />
                <Figure label="Open" value={String(t.open)} strong={false} />
                <Figure label="Oldest waiting" value={age || "None"} strong={Boolean(age)} />
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Figure({ label, value, strong }: { label: string; value: string; strong: boolean }) {
  return (
    <div className="rounded-md bg-surface-dim/50 px-2 py-2">
      <div className={cn("text-base", strong ? "font-semibold text-ink" : "text-ink-muted")}>{value}</div>
      <div className="text-[10px] uppercase tracking-wide text-ink-muted/80">{label}</div>
    </div>
  );
}
