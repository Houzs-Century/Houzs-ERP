/* HR · OT Requests (redesign look, real data). One payroll month of overtime
 * windows (the 23rd to the 22nd, owner 2026-12-29; the server picks the days)
 * workers reported on the phone, any status; HR confirms or rejects here and
 * only confirmed overtime is paid (pay itself is computed in Payroll, so there
 * is no amount column on this page). Four stat cards, a month picker, filter
 * chips (Waiting / Confirmed / Rejected / All), the shared DataTable with a
 * 06:00-22:00 time bar per window, and Confirm / Reject.
 *
 * HR (hr.employees.manage) can also change a window or add one: OtEditModal.
 *
 * Mounted only for hr.ot.confirm (HrEmployees gates it); the server re-checks
 * every review. Endpoint and review match the phone + desktop OT feature
 * (#5849): GET /api/attendance/ot/admin, POST /api/attendance/ot/:id/review. */
import { useEffect, useMemo, useState } from "react";
import { requestParam } from "../../lib/rowInView";
import type { ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import { DataTable, type Column } from "../../components/DataTable";
import { useQuery } from "../../hooks/useQuery";
import { useDialog } from "../../hooks/useDialog";
import { useToast } from "../../hooks/useToast";
import { formatDate } from "../../lib/utils";
import { todayMY } from "../../../../shared/src/vendor/shared/format";
import { Person, Tag, TimeSpan } from "./HrTablePage";
import { OtEditModal, type OtEditTarget } from "./OtEditModal";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
const hhmm = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const windowLabel = (startMin: number, endMin: number) => `${hhmm(startMin)}–${hhmm(endMin)}${endMin >= 1440 ? " (+1)" : ""}`;
const hoursLabel = (min: number) => {
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h}h ${String(m).padStart(2, "0")}m` : `${h}h`;
};

type OtStatus = "PENDING" | "CONFIRMED" | "REJECTED";
type OtClaim = {
  id: number;
  workDate: string;
  startMin: number;
  endMin: number;
  note: string;
  status: OtStatus;
  rejectReason: string | null;
  employeeName: string;
  empNo: string;
  reviewedAt: string | null;
};
type OtAdmin = { month: string; cycle: { from: string; to: string }; claims: OtClaim[] };

type FilterKey = OtStatus | "ALL";
const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "PENDING", label: "Waiting" }, { key: "CONFIRMED", label: "Confirmed" }, { key: "REJECTED", label: "Rejected" }, { key: "ALL", label: "All" },
];
const STATUS_TAG: Record<OtStatus, { tone: "ok" | "warn" | "bad"; label: string }> = {
  PENDING: { tone: "warn", label: "Waiting" },
  CONFIRMED: { tone: "ok", label: "Confirmed" },
  REJECTED: { tone: "bad", label: "Rejected" },
};
const minutesOf = (c: OtClaim) => c.endMin - c.startMin;
const hoursOf = (c: OtClaim) => Math.round((minutesOf(c) / 60) * 100) / 100;
const totalMin = (rows: OtClaim[]) => rows.reduce((s, c) => s + minutesOf(c), 0);
const reviewedOn = (c: OtClaim) => c.reviewedAt?.slice(0, 10) ?? "";

const COLUMNS: Column<OtClaim>[] = [
  { key: "employee", label: "Employee", width: "230px", getValue: (c) => c.employeeName, searchValue: (c) => `${c.empNo} ${c.employeeName}`, render: (c) => <Person name={c.employeeName} sub={c.empNo} /> },
  { key: "empNo", label: "Emp No", width: "100px", defaultHidden: true, getValue: (c) => c.empNo, render: (c) => c.empNo },
  { key: "date", label: "OT Date", width: "150px", filterType: "date", getValue: (c) => c.workDate, dateValue: (c) => c.workDate, render: (c) => <span><span className="block font-semibold text-ink">{formatDate(c.workDate)}</span>{c.reviewedAt && <span className="block text-[10.5px] text-ink-muted">Reviewed {formatDate(reviewedOn(c))}</span>}</span> },
  {
    key: "time",
    label: "Time",
    width: "270px",
    description: "The bar runs from 06:00 to 22:00. (+1) means it ended the next day.",
    getValue: (c) => windowLabel(c.startMin, c.endMin),
    sortCompare: (a, b) => a.startMin - b.startMin || a.endMin - b.endMin,
    render: (c) => (
      <span className="flex items-center gap-2">
        <span className="hidden min-w-0 flex-1 sm:block"><TimeSpan startMin={c.startMin} endMin={c.endMin} tone="bg-accent" /></span>
        <span className="shrink-0 font-mono text-[11px] sm:w-[104px] sm:text-right text-ink-muted">{windowLabel(c.startMin, c.endMin)}</span>
      </span>
    ),
  },
  { key: "hours", label: "Hours", width: "100px", align: "right", filterType: "number", getValue: hoursOf, numberValue: hoursOf, render: (c) => <span className="font-semibold text-ink">{hoursLabel(minutesOf(c))}</span>, total: (rows) => hoursLabel(totalMin(rows)) },
  { key: "note", label: "What They Did", width: "280px", getValue: (c) => c.note, render: (c) => <span className="text-ink-secondary">{c.note}</span> },
  { key: "status", label: "Status", width: "140px", getValue: (c) => STATUS_TAG[c.status].label, render: (c) => <span><Tag tone={STATUS_TAG[c.status].tone}>{STATUS_TAG[c.status].label}</Tag>{c.status === "REJECTED" && c.rejectReason && <span className="block truncate text-[10.5px] text-ink-muted" title={c.rejectReason}>{c.rejectReason}</span>}</span> },
  { key: "reviewed", label: "Reviewed On", width: "130px", defaultHidden: true, filterType: "date", getValue: reviewedOn, dateValue: reviewedOn, render: (c) => (c.reviewedAt ? formatDate(reviewedOn(c)) : "") },
  { key: "rejectReason", label: "Reject Reason", width: "200px", defaultHidden: true, getValue: (c) => c.rejectReason ?? "", render: (c) => c.rejectReason ?? "" },
];

const GHOST = "rounded-md border border-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink-secondary hover:bg-surface-2 disabled:opacity-50";

export function OtRequestsPage({ canEdit }: { canEdit: boolean }) {
  const toast = useToast();
  const dialog = useDialog();
  const [params, setParams] = useSearchParams();
  const focusId = requestParam(params);
  const picked = /^\d{4}-\d{2}$/.exec(params.get("period") ?? "")?.[0] ?? null;
  const thisMonth = todayMY().slice(0, 7);
  const ask = picked == null && focusId != null ? `request=${focusId}` : `month=${picked ?? thisMonth}`;
  const q = useQuery<OtAdmin>(["attendance-ot-admin", ask], () => api.get<OtAdmin>(`/api/attendance/ot/admin?${ask}`), [ask], { keepPreviousData: true });
  const period = picked ?? (focusId != null ? q.data?.month : undefined) ?? thisMonth;
  const cycle = q.data?.month === period ? q.data.cycle : null;
  const [filter, setFilter] = useState<FilterKey>(focusId ? "ALL" : "PENDING");
  useEffect(() => { if (focusId) setFilter("ALL"); }, [focusId]);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [editing, setEditing] = useState<OtEditTarget | "new" | null>(null);

  const setPeriod = (next: string) =>
    next &&
    setParams(
      (x) => {
        const n = new URLSearchParams(x);
        n.set("period", next);
        return n;
      },
      { replace: true },
    );

  const claims = useMemo(() => q.data?.claims ?? [], [q.data]);
  const counts = useMemo(() => ({
    PENDING: claims.filter((c) => c.status === "PENDING").length,
    CONFIRMED: claims.filter((c) => c.status === "CONFIRMED").length,
    REJECTED: claims.filter((c) => c.status === "REJECTED").length,
    ALL: claims.length,
  }), [claims]);
  const pendingMin = totalMin(claims.filter((c) => c.status === "PENDING"));
  const confirmedMin = totalMin(claims.filter((c) => c.status === "CONFIRMED"));

  const shown = useMemo(() => claims.filter((c) => filter === "ALL" || c.status === filter), [claims, filter]);
  const focused = focusId != null && shown.some((c) => c.id === focusId);

  async function review(c: OtClaim, decision: "confirm" | "reject") {
    if (decision === "reject" && !(await dialog.confirm({ title: `Reject ${c.empNo} ${c.employeeName}'s overtime ${formatDate(c.workDate)} ${windowLabel(c.startMin, c.endMin)}?`, confirmLabel: "Reject", tone: "danger" }))) return;
    setBusyId(c.id);
    try {
      await api.post(`/api/attendance/ot/${c.id}/review`, { decision, reason: "" });
      toast.success(decision === "confirm" ? "Overtime confirmed" : "Overtime rejected");
      q.reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update that overtime.");
    } finally {
      setBusyId(null);
    }
  }

  const columns: Column<OtClaim>[] = [
    ...COLUMNS,
    {
      key: "actions",
      label: "Actions",
      width: "220px",
      align: "right",
      canHide: false,
      render: (c) => (
        <span className="flex items-center justify-end gap-1.5">
          {canEdit && <button type="button" disabled={busyId === c.id} onClick={() => setEditing(c)} className={GHOST}>Change</button>}
          {c.status === "PENDING" && (
            <>
              <button type="button" disabled={busyId === c.id} onClick={() => void review(c, "reject")} className={GHOST}>Reject</button>
              <button type="button" disabled={busyId === c.id} onClick={() => void review(c, "confirm")} className="rounded-md bg-primary px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-primary-ink disabled:opacity-50">Confirm</button>
            </>
          )}
        </span>
      ),
    },
  ];

  const toolbar = (
    <span className="flex flex-wrap items-center gap-2">
      <input type="month" aria-label="Month" value={period} onChange={(e) => setPeriod(e.target.value)} className="h-8 rounded-md border border-border bg-surface px-2 text-[12px] text-ink focus:border-primary focus:outline-none" />
      {cycle && <span className="whitespace-nowrap text-[11px] text-ink-muted">{formatDate(cycle.from)} – {formatDate(cycle.to)}</span>}
      <span className="flex flex-wrap items-center gap-0.5 rounded-lg bg-surface-2 p-0.5">
        {FILTERS.map((f) => (
          <button key={f.key} type="button" aria-pressed={filter === f.key} onClick={() => setFilter(f.key)} className={cx("h-7 rounded px-2.5 text-[12px] font-semibold", filter === f.key ? "bg-surface text-primary shadow-sm" : "text-ink-muted hover:text-ink")}>
            {f.label}{f.key !== "ALL" ? ` (${counts[f.key]})` : ""}
          </button>
        ))}
      </span>
      {canEdit && <button type="button" onClick={() => setEditing("new")} className="h-8 rounded-md bg-primary px-3 text-[12px] font-semibold text-white hover:bg-primary-ink">Add overtime</button>}
    </span>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-6 py-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat bar="bg-time" label="Waiting" value={counts.PENDING} sub={`${hoursLabel(pendingMin)} to review`} />
        <Stat bar="bg-synced" label="Confirmed" value={<span>{Math.round((confirmedMin / 60) * 10) / 10} <span className="text-[13px] text-ink-muted">hrs</span></span>} sub={`${counts.CONFIRMED} windows this pay period`} />
        <Stat bar="bg-err" label="Rejected" value={counts.REJECTED} sub="this pay period" />
        <Stat bar="bg-primary" label="All windows" value={counts.ALL} sub="reported this pay period" />
      </div>

      <DataTable<OtClaim>
        tableId="hr-ot-requests"
        documentLabel="OT requests"
        columns={columns}
        mobileCard={{ primary: "employee", sub: "date", state: "status", cells: ["time", "hours", "note"] }}
        rows={q.data ? shown : null}
        loading={q.loading}
        error={q.error}
        emptyLabel="No overtime reported for this pay period."
        getRowKey={(c) => c.id}
        scrollToRow={focused ? { key: String(focusId), nonce: focusId } : null}
        persistFilters={focusId == null}
        clientSearch={{ placeholder: "Search employee or reason" }}
        exportName={`ot-requests-${period}`}
        exportXlsx
        toolbarExtra={toolbar}
      />

      <div className="flex items-center justify-between px-1 text-[11px]">
        <span className="text-ink-muted">{counts.PENDING} waiting · {hoursLabel(confirmedMin)} confirmed this pay period</span>
        <span className="text-ink-soft">Only confirmed overtime is paid</span>
      </div>
      {editing && <OtEditModal target={editing} onClose={() => setEditing(null)} onSaved={() => q.reload()} />}
    </div>
  );
}

function Stat({ bar, label, value, sub }: { bar: string; label: string; value: ReactNode; sub: string }) {
  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface">
      <div className={cx("h-[3px] w-full", bar)} />
      <div className="px-3.5 py-3">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{label}</div>
        <div className="mt-1 text-[22px] font-bold leading-none text-ink">{value}</div>
        <div className="mt-1.5 text-[11px] text-ink-muted">{sub}</div>
      </div>
    </div>
  );
}
