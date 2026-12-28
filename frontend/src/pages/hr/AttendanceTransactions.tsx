import { useMemo } from "react";
import { DataTable, type Column } from "../../components/DataTable";
import { DateField } from "../../vendor/scm/components/DateField";
import { DAY_NAMES } from "../../lib/meetings";
import { Person, Tag } from "./HrTablePage";
import { useAttendanceTransactions, type AttendanceTransaction } from "./hrApi";
import { SHOW_OPTIONS, matchesShow, minutesLabel, summarise, transactionStatus, type TransactionShow } from "./attendanceTransactionRules";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
const weekday = (ymd: string) => DAY_NAMES[new Date(`${ymd}T00:00:00Z`).getUTCDay()];

type Row = AttendanceTransaction;

function minuteColumn(key: string, label: string, of: (r: Row) => number, tone: string): Column<Row> {
  return {
    key,
    label,
    align: "right",
    width: "90px",
    filterType: "number",
    getValue: of,
    numberValue: of,
    exportLabel: `${label} (min)`,
    render: (r) => (of(r) > 0 ? <span className={cx("font-mono font-semibold", tone)}>{minutesLabel(of(r))}</span> : <span className="text-ink-muted">-</span>),
  };
}

const clock = (v: string | undefined) => (v ? <span className="font-mono">{v}</span> : <span className="text-ink-muted">-</span>);
const remarksOf = (r: Row) => [r.holiday, r.day?.lateBeforeAdjustMin ? `Late adjusted by HR from ${minutesLabel(r.day.lateBeforeAdjustMin)}` : null, r.day?.in && r.restDay ? "Worked on Sunday" : null, r.day?.halfLeave, r.day?.notes].filter(Boolean).join("; ");
const workedMin = (r: Row) => (r.day && !r.day.open && !r.day.forgotOut ? r.day.regularMin + r.day.otMin : 0);

const COLUMNS: Column<Row>[] = [
  { key: "date", label: "Date", width: "125px", filterType: "date", getValue: (r) => r.workDate, dateValue: (r) => r.workDate, render: (r) => <span className="font-mono">{r.workDate}</span> },
  { key: "day", label: "Day", width: "60px", getValue: (r) => weekday(r.workDate), render: (r) => weekday(r.workDate) },
  { key: "empNo", label: "Emp No", width: "90px", defaultHidden: true, getValue: (r) => r.empNo, render: (r) => r.empNo },
  { key: "employee", label: "Employee", width: "240px", getValue: (r) => r.name, searchValue: (r) => `${r.empNo} ${r.name}`, render: (r) => <Person name={r.name} sub={r.empNo} /> },
  { key: "department", label: "Department", width: "170px", defaultHidden: true, getValue: (r) => r.department ?? "", render: (r) => r.department ?? "-" },
  { key: "shift", label: "Shift", width: "175px", getValue: (r) => `${r.shiftStart} - ${r.shiftEnd}`, render: (r) => <span className="whitespace-nowrap tabular-nums">{r.shiftStart}-{r.shiftEnd}</span> },
  { key: "in", label: "Time In", width: "80px", getValue: (r) => r.day?.in?.clock ?? "", render: (r) => clock(r.day?.in?.clock) },
  { key: "out", label: "Time Out", width: "105px", getValue: (r) => r.day?.out?.clock ?? "", render: (r) => clock(r.day?.out?.clock) },
  minuteColumn("late", "Late", (r) => r.day?.lateMin ?? 0, "text-time"),
  minuteColumn("early", "Early Out", (r) => r.earlyOutMin, "text-time"),
  { key: "status", label: "Status", width: "130px", getValue: (r) => transactionStatus(r).label, render: (r) => { const s = transactionStatus(r); return <Tag tone={s.tone}>{s.label}</Tag>; } },
  minuteColumn("worked", "Worked", workedMin, "text-ink"),
  minuteColumn("ot", "OT", (r) => r.day?.otMin ?? 0, "text-ink"),
  { key: "remarks", label: "Remarks", width: "200px", getValue: remarksOf, render: (r) => <span className="text-ink-secondary">{remarksOf(r)}</span> },
];

export function AttendanceTransactions({ from, to, today, show, employeeId, onChange, onFix }: {
  from: string;
  to: string;
  today: string;
  show: TransactionShow;
  employeeId: number | null;
  onChange: (set: Record<string, string>) => void;
  onFix: ((row: AttendanceTransaction, reload: () => void) => void) | null;
}) {
  const q = useAttendanceTransactions(from, to);
  const all = useMemo(() => q.data?.rows ?? [], [q.data]);
  const people = useMemo(() => [...new Map(all.map((r) => [r.employeeId, { id: r.employeeId, empNo: r.empNo, name: r.name }])).values()], [all]);
  const mine = useMemo(() => (employeeId == null ? all : all.filter((r) => r.employeeId === employeeId)), [all, employeeId]);
  const rows = useMemo(() => mine.filter((r) => matchesShow(r, show)), [mine, show]);
  const sum = useMemo(() => summarise(mine), [mine]);
  const countOf: Record<TransactionShow, number> = { all: mine.length, late: sum.lateDays, early: sum.earlyDays, noout: sum.noOut, norecord: sum.noRecord };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2.5">
        <span className="w-[130px]"><DateField value={from} max={to} onChange={(iso) => iso && onChange({ from: iso })} aria-label="From date" /></span>
        <span className="text-[12px] text-ink-muted">to</span>
        <span className="w-[130px]"><DateField value={to} min={from} max={today} onChange={(iso) => iso && onChange({ to: iso })} aria-label="To date" /></span>
        <select aria-label="Employee" className="h-8 rounded-md border border-border bg-surface px-2 text-[12px] text-ink" value={employeeId ?? ""} onChange={(e) => onChange({ emp: e.target.value })}>
          <option value="">All employees</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.empNo} {p.name}</option>)}
        </select>
        <span className="flex flex-wrap items-center gap-0.5 rounded-lg bg-surface-2 p-0.5">
          {SHOW_OPTIONS.map((o) => (
            <button key={o.key} type="button" aria-pressed={show === o.key} onClick={() => onChange({ show: o.key })} className={cx("h-7 rounded px-2.5 text-[12px] font-semibold", show === o.key ? "bg-surface text-primary shadow-sm" : "text-ink-muted hover:text-ink")}>
              {o.label} <span className="font-mono text-[11px]">{q.data ? countOf[o.key] : "-"}</span>
            </button>
          ))}
        </span>
        {q.data && (
          <span className="ml-auto text-[12px] text-ink-muted">
            Late <span className="font-semibold text-time">{sum.lateDays}</span> of {sum.punched} days clocked in, {sum.latePeople} {sum.latePeople === 1 ? "person" : "people"}, total <span className="font-semibold text-time">{minutesLabel(sum.lateMin)}</span>
          </span>
        )}
      </div>
      <DataTable<Row>
        tableId="hr-attendance-transactions"
        documentLabel="Attendance transactions"
        columns={COLUMNS}
        mobileCard={{ primary: "employee", sub: "date", state: "status", cells: ["in", "out", "shift"] }}
        rows={q.data ? rows : null}
        loading={q.loading}
        error={q.error}
        emptyLabel="Nothing in this period."
        getRowKey={(r) => `${r.employeeId}-${r.workDate}`}
        onRowClick={onFix ? (r) => onFix(r, q.reload) : undefined}
        defaultSort={(a, b) => b.workDate.localeCompare(a.workDate) || a.empNo.localeCompare(b.empNo)}
        clientSearch={{ placeholder: "Search employee, department, remarks" }}
        exportName={`attendance-transactions-${from}-to-${to}`}
        exportXlsx
      />
    </div>
  );
}
