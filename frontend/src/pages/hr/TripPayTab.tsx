import { useCallback, useMemo, useState } from "react";
import { Check, ClipboardPaste, Pencil, Plus, RefreshCw, Settings2, Trash2 } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import { DataTable, type Column } from "../../components/DataTable";
import { FilterPills } from "../../components/FilterPills";
import { ResizableDrawer } from "../../components/ResizableDrawer";
import { TabStrip } from "../../components/TabStrip";
import { useDialog } from "../../hooks/useDialog";
import { useToast } from "../../hooks/useToast";
import { formatDate, formatDateTime } from "../../lib/utils";
import { senToRm } from "../../lib/money";
import { fmtSen, todayMY } from "../../../../shared/src/vendor/shared/format";
import { DateField } from "../../vendor/scm/components/DateField";
import { TRIP_EVENT_LABEL, TRIP_EVENT_TYPES, TRIP_JOB_LABEL, TRIP_JOB_TYPES, isFairJob, tripMonthOf, type TripAmounts, type TripEventType, type TripJobType } from "../../vendor/shared/hr-trip-pay";
import { Field, Pill, errText, ghostBtn, inputCls, primaryBtn } from "../pos-admin/posAdminUi";
import { HrPageHeader } from "./HrPageHeader";
import { HR, rmFromSen, senFromRm, useTripPay, type TripPersonPay, type TripRowOut } from "./hrApi";
import { CheckCell, PlanningCell, PlanningSection, TRIP_FILTERS, notInHr, originText, planningText, problemText, redNamesText, type TripFilter } from "./tripPlanning";
import { TripRatesDrawer } from "./TripRatesDrawer";
import { useOpenedOn, useToday } from "../../hooks/useToday";

const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const SOURCE: Record<TripRowOut["source"], string> = { SHEET: "Pasted", PLANNING: "Planning", MANUAL: "Added" };
const money = (sen: number) => (sen ? fmtSen(sen) : null);
/** The RM number (not sen) the Excel export writes for a money column, with its
 *  `exportFormat: "money"` cell format. Blank for zero, so a nil pay cell exports
 *  empty like the grid shows it. getValue stays in sen for sorting and filtering. */
export const moneyRm = (sen: number): number | null => (sen ? senToRm(sen) : null);

/** "Exhibition · 1st trip" for a Setup / Dismantle row; empty for any other job. */
export function eventTripText(r: Pick<TripRowOut, "jobType" | "eventType" | "pay">): string {
  if (!isFairJob(r.jobType)) return "";
  const ev = TRIP_EVENT_LABEL[r.eventType ?? "EXHIBITION"] + (r.eventType ? "" : "?");
  if (r.pay.tripOfDay == null) return ev;
  return `${ev} · ${r.pay.tripOfDay === 2 ? "2nd" : "1st"} trip${r.pay.sameJob ? " (same job)" : ""}`;
}

function Kpi({ label, value, sub, bar = "bg-accent" }: { label: string; value: string; sub?: string; bar?: string }) {
  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface">
      <div className={`h-[3px] w-full ${bar}`} />
      <div className="px-3.5 py-3">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{label}</div>
        <div className="mt-1 font-money text-[20px] font-bold leading-none text-ink">{value}</div>
        {sub && <div className="mt-1.5 text-[11px] text-ink-muted">{sub}</div>}
      </div>
    </div>
  );
}

function NameCell({ p, matched }: { p: { name: string }; matched: number | null | undefined }) {
  if (!p.name && matched === undefined) return null;
  if (matched == null) return <span className="font-semibold text-err" title="Nobody in Employee Master goes by this name">{p.name || "?"}</span>;
  return <span>{p.name}</span>;
}

const handSetCell = (p: TripPersonPay, k: keyof TripAmounts, text: string | null) =>
  p.handSet?.set[k] != null ? <span title={`Set by HR. Worked out: ${fmtSen(p.handSet.computed[k])}`}>{text ?? fmtSen(0)} (HR)</span> : text;

/** Columns for the two Trip Pay tables, lifted to module scope so the Excel
 *  export can be unit-tested: money columns must write ringgit, not sen. */
export const peopleCols: Column<TripPersonPay>[] = [
    { key: "empNo", label: "Emp No", getValue: (p) => p.empNo, render: (p) => <span className="font-mono text-[11px] font-semibold text-accent">{p.empNo}</span> },
    { key: "name", label: "Name", getValue: (p) => p.name, render: (p) => p.name },
    { key: "role", label: "Role", getValue: (p) => (p.drove ? "Driver" : "Helper"), render: (p) => (p.drove ? <Pill tone="info">Driver</Pill> : <Pill tone="muted">Helper</Pill>) },
    { key: "base", label: "Commission Base", align: "right", getValue: (p) => p.commission.baseSen, exportValue: (p) => (p.drove ? moneyRm(p.commission.baseSen) : null), exportFormat: "money", render: (p) => (p.drove ? fmtSen(p.commission.baseSen) : null) },
    {
      key: "rate",
      label: "Rate",
      align: "right",
      getValue: (p) => p.commission.lines[0]?.rateBps ?? 0,
      render: (p) => (p.commission.lines.length ? <span className="font-mono text-[11px]">{p.commission.lines.map((l) => pct(l.rateBps)).join(" / ")}</span> : null),
    },
    {
      key: "missed",
      label: "Missed Work Days",
      align: "right",
      getValue: (p) => p.missed?.days ?? 0,
      render: (p) =>
        p.missed ? (
          <span className={p.missed.days > 0 ? "text-err" : ""}>
            {p.missed.days}
            {p.missed.override != null ? " (HR)" : p.missed.noAttendance ? " (no punches)" : ""}
          </span>
        ) : null,
    },
    { key: "commission", label: "Commission", align: "right", getValue: (p) => p.commission.amountSen, exportValue: (p) => (p.drove || p.commission.setByHr ? moneyRm(p.commission.amountSen) : null), exportFormat: "money", render: (p) => handSetCell(p, "commissionSen", p.drove ? fmtSen(p.commission.amountSen) : p.commission.setByHr ? money(p.commission.amountSen) : null), total: (r) => fmtSen(r.reduce((s, p) => s + p.commission.amountSen, 0)) },
    { key: "allowance", label: "Job Allowances", align: "right", getValue: (p) => p.jobAllowanceSen, exportValue: (p) => moneyRm(p.jobAllowanceSen), exportFormat: "money", render: (p) => handSetCell(p, "jobAllowanceSen", money(p.jobAllowanceSen)), total: (r) => fmtSen(r.reduce((s, p) => s + p.jobAllowanceSen, 0)) },
    { key: "outstation", label: "Outstation", align: "right", getValue: (p) => p.outstationSen, exportValue: (p) => moneyRm(p.outstationSen), exportFormat: "money", render: (p) => handSetCell(p, "outstationSen", money(p.outstationSen)), total: (r) => fmtSen(r.reduce((s, p) => s + p.outstationSen, 0)) },
    { key: "overnight", label: "Overnight", align: "right", getValue: (p) => p.overnightSen, exportValue: (p) => moneyRm(p.overnightSen), exportFormat: "money", render: (p) => handSetCell(p, "overnightSen", money(p.overnightSen)), total: (r) => fmtSen(r.reduce((s, p) => s + p.overnightSen, 0)) },
    { key: "total", label: "Total", align: "right", getValue: (p) => p.totalSen, exportValue: (p) => moneyRm(p.totalSen), exportFormat: "money", render: (p) => <span className="font-semibold">{fmtSen(p.totalSen)}</span>, total: (r) => fmtSen(r.reduce((s, p) => s + p.totalSen, 0)) },
];

export function buildPeopleCols({ canEdit, edit }: { canEdit: boolean; edit: (p: TripPersonPay) => void }): Column<TripPersonPay>[] {
  if (!canEdit) return peopleCols;
  return [
    ...peopleCols,
    {
      key: "actions",
      label: "",
      disableSort: true,
      getValue: () => "",
      render: (p) => (
        <button
          type="button"
          className="text-ink-muted hover:text-accent"
          aria-label={`Edit ${p.name}`}
          onClick={(e) => {
            e.stopPropagation();
            edit(p);
          }}
        >
          <Pencil size={12} />
        </button>
      ),
    },
  ];
}

const runKey = (r: TripRowOut) => `${r.tripDate}|${r.lorryPlate.replace(/\s+/g, "").toUpperCase()}`;

/** The heading of each lorry-day: date, lorry, crew, Local Total, and what is left to check. */
export function runLabels(rows: readonly TripRowOut[]): Map<string, string> {
  const runs = new Map<string, TripRowOut[]>();
  for (const r of rows) runs.set(runKey(r), [...(runs.get(runKey(r)) ?? []), r]);
  return new Map(
    [...runs].map(([key, list]) => {
      const crew = [...new Set(list.flatMap((r) => [r.driver1.name, r.driver2.name, r.helper1.name, r.helper2.name]).filter(Boolean))];
      const total = list.reduce((s, r) => s + (r.jobType === "TRANSFER" ? 0 : r.localTotalSen), 0);
      const left = list.filter((r) => r.checkedAt == null).length;
      return [key, [formatDate(list[0].tripDate), list[0].lorryPlate || "No lorry", crew.join(", "), money(total), left ? `${left} to check` : "Checked"].filter(Boolean).join(" · ")];
    }),
  );
}

export function buildRowCols({ canEdit, busy, setJobType, setEditing, remove, check, choose }: {
  canEdit: boolean;
  busy: boolean;
  setJobType: (r: TripRowOut, jobType: TripJobType) => void;
  setEditing: (r: TripRowOut) => void;
  remove: (r: TripRowOut) => void;
  check: (rows: TripRowOut[], checked: boolean) => void;
  choose: (r: TripRowOut, use: "planning" | "mine") => void;
}): Column<TripRowOut>[] {
  return [
    { key: "checked", label: "Checked", getValue: (r) => (r.checkedAt ? "Checked" : "Not checked"), render: (r) => <CheckCell r={r} canEdit={canEdit} busy={busy} check={check} /> },
    { key: "date", label: "Date", getValue: (r) => r.tripDate, render: (r) => <span className="font-mono">{formatDate(r.tripDate)}</span> },
    {
      key: "docNo",
      label: "Doc No.",
      getValue: (r) => r.docNo,
      render: (r) => (
        <span className="inline-flex items-center gap-1 group-data-[wrap]/cell:flex-wrap">
          {r.docNo}
          {r.hrEdited && <Pill tone="muted">Edited</Pill>}
        </span>
      ),
    },
    { key: "planning", label: "Delivery Planning", getValue: planningText, render: (r) => <PlanningCell r={r} canEdit={canEdit} busy={busy} choose={choose} open={setEditing} /> },
    { key: "origin", label: "Comes from", getValue: originText, render: originText },
    { key: "why", label: "To fix", defaultHidden: true, getValue: problemText, render: problemText },
    { key: "transferTo", label: "Transfer To", defaultHidden: true, getValue: (r) => r.transferTo, render: (r) => r.transferTo },
    { key: "refNo", label: "Ref No.", defaultHidden: true, getValue: (r) => r.refNo, render: (r) => r.refNo },
    {
      key: "jobType",
      label: "Job Type",
      getValue: (r) => TRIP_JOB_LABEL[r.jobType],
      render: (r) =>
        canEdit ? (
          <select className="h-6 max-w-full rounded border border-border bg-surface px-1 text-[11px]" value={r.jobType} disabled={busy} aria-label="Job type" onClick={(e) => e.stopPropagation()} onChange={(e) => setJobType(r, e.target.value as TripJobType)}>
            {TRIP_JOB_TYPES.map((k) => (
              <option key={k} value={k}>
                {TRIP_JOB_LABEL[k]}
              </option>
            ))}
          </select>
        ) : (
          TRIP_JOB_LABEL[r.jobType]
        ),
    },
    { key: "eventTrip", label: "Event / Trip That Day", getValue: (r) => eventTripText(r), render: (r) => eventTripText(r) },
    { key: "state", label: "State", getValue: (r) => r.state, render: (r) => r.state },
    { key: "postcode", label: "Postcode", getValue: (r) => r.postcode, render: (r) => <span className="font-mono">{r.postcode}</span> },
    { key: "lorry", label: "Lorry", defaultHidden: true, getValue: (r) => r.lorryPlate, render: (r) => r.lorryPlate },
    {
      key: "driver",
      label: "Driver",
      getValue: (r) => [r.driver1.name, r.driver2.name].filter(Boolean).join(", "),
      render: (r) => (
        <span className="inline-flex gap-1 group-data-[wrap]/cell:flex-wrap">
          <NameCell p={r.driver1} matched={r.matched.driver1} />
          {r.driver2.name && <NameCell p={r.driver2} matched={r.matched.driver2} />}
        </span>
      ),
    },
    {
      key: "helper",
      label: "Helper",
      getValue: (r) => [r.helper1.name, r.helper2.name].filter(Boolean).join(", "),
      render: (r) => (
        <span className="inline-flex gap-1 group-data-[wrap]/cell:flex-wrap">
          <NameCell p={r.helper1} matched={r.matched.helper1} />
          {r.helper2.name && <NameCell p={r.helper2} matched={r.matched.helper2} />}
        </span>
      ),
    },
    { key: "localTotal", label: "Local Total", align: "right", getValue: (r) => (r.jobType === "TRANSFER" ? "" : r.localTotalSen), exportValue: (r) => (r.jobType === "TRANSFER" ? null : moneyRm(r.localTotalSen)), exportFormat: "money", render: (r) => money(r.jobType === "TRANSFER" ? 0 : r.localTotalSen), total: (rows) => fmtSen(rows.reduce((s, r) => s + (r.jobType === "TRANSFER" ? 0 : r.localTotalSen), 0)) },
    { key: "allowance", label: "Allowance", align: "right", getValue: (r) => r.pay.allowanceSen, exportValue: (r) => moneyRm(r.pay.allowanceSen), exportFormat: "money", render: (r) => money(r.pay.allowanceSen), total: (rows) => fmtSen(rows.reduce((s, r) => s + r.pay.allowanceSen, 0)) },
    { key: "outstation", label: "Outstation", align: "right", getValue: (r) => r.pay.outstationSen, exportValue: (r) => moneyRm(r.pay.outstationSen), exportFormat: "money", render: (r) => money(r.pay.outstationSen), total: (rows) => fmtSen(rows.reduce((s, r) => s + r.pay.outstationSen, 0)) },
    { key: "overnight", label: "Overnight", align: "right", getValue: (r) => r.pay.overnightSen, exportValue: (r) => moneyRm(r.pay.overnightSen), exportFormat: "money", render: (r) => money(r.pay.overnightSen), total: (rows) => fmtSen(rows.reduce((s, r) => s + r.pay.overnightSen, 0)) },
    { key: "run", label: "Date and Lorry", defaultHidden: true, getValue: runKey, exportValue: (r) => `${formatDate(r.tripDate)} ${r.lorryPlate}`.trim(), render: (r) => `${formatDate(r.tripDate)} ${r.lorryPlate}` },
    {
      key: "actions",
      label: "",
      disableSort: true,
      getValue: () => "",
      render: (r) =>
        canEdit ? (
          <span className="inline-flex gap-2">
            <button type="button" className="text-ink-muted hover:text-accent" aria-label="Edit row" onClick={() => setEditing(r)}>
              <Pencil size={12} />
            </button>
            <button type="button" className="text-ink-muted hover:text-err" aria-label="Remove row" onClick={() => void remove(r)}>
              <Trash2 size={12} />
            </button>
          </span>
        ) : null,
    },
  ];
}

export function TripPayTab() {
  const toast = useToast();
  const dialog = useDialog();
  const [params, setParams] = useSearchParams();
  const opened = useOpenedOn(tripMonthOf(useToday()));
  const month = /^\d{4}-\d{2}$/.test(params.get("month") ?? "") ? (params.get("month") as string) : opened;
  const setParam = (set: Record<string, string | null>) =>
    setParams(
      (x) => {
        const n = new URLSearchParams(x);
        for (const [k, v] of Object.entries(set)) if (v == null) n.delete(k);
        else n.set(k, v);
        return n;
      },
      { replace: true },
    );
  const view = params.get("view") === "trips" ? "trips" : "summary";
  const active = TRIP_FILTERS.find((x) => x.value === params.get("filter"));
  const showing: TripFilter = active?.value ?? (params.get("filter") === "all" ? "all" : "problems");
  const q = useTripPay(month);
  const d = q.data;
  const [busy, setBusy] = useState(false);
  const [paste, setPaste] = useState<string | null>(null);
  const [editing, setEditing] = useState<TripRowOut | "new" | null>(null);
  const [person, setPerson] = useState<TripPersonPay | null>(null);
  const [rates, setRates] = useState(false);
  const canEdit = !!d?.canManage && !d.locked;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      q.reload();
      return true;
    } catch (e) {
      toast.error(errText(e, "Could not update the trip month."));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const replaceWarning = (d?.sources ?? []).includes("SHEET") ? " The pasted rows are replaced; rows added or corrected by hand stay." : "";
  const importPaste = async () => {
    if (!paste?.trim()) return;
    if (await run(() => api.post(`${HR}/trip-pay/import`, { month, text: paste }), "Trip Report pasted")) setPaste(null);
  };
  const pull = async () => {
    if (
      !(await dialog.confirm({
        title: `Read Delivery Planning for ${month}?`,
        message: `Every stop of our own lorry runs and every project Setup / Dismantle from ${d?.first ?? ""} to ${d?.last ?? ""} becomes a row; changed stops are updated, rows corrected by hand are kept, and a stop that is gone is flagged. This also runs every night by itself.${replaceWarning}`,
        confirmLabel: "Read",
      }))
    )
      return;
    await run(() => api.post(`${HR}/trip-pay/pull`, { month }), "Delivery Planning read");
  };
  const setJobType = (r: TripRowOut, jobType: TripJobType) =>
    void run(
      () =>
        api.patch(`${HR}/trip-pay/rows/${r.id}`, {
          tripDate: r.tripDate,
          docNo: r.docNo,
          transferTo: r.transferTo,
          refNo: r.refNo,
          jobType,
          eventType: r.eventType,
          localTotalSen: r.localTotalSen,
          state: r.state,
          postcode: r.postcode,
          lorryPlate: r.lorryPlate,
          driver1: r.driver1.name,
          driver2: r.driver2.name,
          helper1: r.helper1.name,
          helper2: r.helper2.name,
        }),
      "Row updated",
    );
  const remove = async (r: TripRowOut) => {
    if (!(await dialog.confirm({ title: `Remove the ${formatDate(r.tripDate)} row ${r.docNo}?`, confirmLabel: "Remove", tone: "danger" }))) return;
    await run(() => api.del(`${HR}/trip-pay/rows/${r.id}`), "Row removed");
  };

  const check = async (rows: TripRowOut[], checked: boolean) => {
    setBusy(true);
    try {
      const res = await api.post<{ done: number; skipped: number }>(`${HR}/trip-pay/rows/check`, { month, checked, rows: rows.map((r) => ({ id: r.id, rev: r.rev })) });
      if (res.skipped) toast.error(`${res.skipped} row(s) not ticked: they differ from Planning or changed since the page was loaded. Look at them again.`);
      else toast.success(checked ? `${res.done} row(s) checked` : `${res.done} row(s) no longer checked`);
    } catch (e) {
      toast.error(errText(e, "Could not save the check."));
    } finally {
      q.reload();
      setBusy(false);
    }
  };
  const choose = async (r: TripRowOut, use: "planning" | "mine") => {
    const ok = await run(() => api.post(`${HR}/trip-pay/rows/${r.id}/planning`, { use, rev: r.rev }), use === "planning" ? "Row now follows Planning" : "Your version is kept");
    if (ok) setEditing(null);
    else q.reload();
  };

  const rowCols = buildRowCols({ canEdit, busy, setJobType, setEditing, remove, check: (rows, on) => void check(rows, on), choose: (r, use) => void choose(r, use) });

  const personCols = buildPeopleCols({ canEdit, edit: setPerson });
  const people = useMemo(() => d?.people ?? [], [d]);
  const everyRow = useMemo(() => d?.rows ?? [], [d]);
  const allRows = useMemo(() => everyRow.filter((r) => !notInHr(r)), [everyRow]);
  const listOf = useCallback((x: (typeof TRIP_FILTERS)[number]) => (x.value === "outside" ? everyRow : allRows).filter(x.test), [everyRow, allRows]);
  const problems = useMemo(() => allRows.filter((r) => problemText(r) !== ""), [allRows]);
  const rows = active ? listOf(active) : showing === "all" ? allRows : problems;
  const labels = useMemo(() => runLabels(allRows), [allRows]);
  const counts = useMemo(() => TRIP_FILTERS.map((x) => ({ value: x.value as TripFilter, label: x.label, count: listOf(x).length })), [listOf]);
  const pills = counts.filter((x) => x.count > 0 || x.value === active?.value);
  const checkRun = (run: string) => {
    const left = canEdit ? allRows.filter((r) => runKey(r) === run && r.checkedAt == null && r.planning.status !== "DIFFERS") : [];
    if (!left.length) return null;
    return (
      <button type="button" className={`${ghostBtn} ml-2 normal-case tracking-normal`} disabled={busy} onClick={(e) => { e.stopPropagation(); void check(left, true); }}>
        <Check size={11} /> Check all {left.length}
      </button>
    );
  };
  return (
    <>
      <HrPageHeader title="Trip Pay" subtitle="Driver commission and crew allowances for the trip month (23rd to 22nd)" />
      <div className="thin-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-6 py-4">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Trip month" className="w-40">
          <input type="month" className={inputCls} value={month} onChange={(e) => e.target.value && setParam({ month: e.target.value === opened ? null : e.target.value })} />
        </Field>
        {d && (
          <span className="pb-2 text-[11px] text-ink-secondary">
            {formatDate(d.first)} to {formatDate(d.last)}, paid on the {month} payslip
          </span>
        )}
        {d?.locked && <span className="pb-2"><Pill tone="info">Payroll approved</Pill></span>}
        <span className="ml-auto flex flex-wrap gap-2 pb-1">
          <button type="button" className={ghostBtn} onClick={() => setRates(true)}>
            <Settings2 size={11} /> Rates
          </button>
          {canEdit && (
            <>
              <button type="button" className={ghostBtn} disabled={busy} onClick={() => setEditing("new")}>
                <Plus size={11} /> Add row
              </button>
              <button type="button" className={ghostBtn} disabled={busy} onClick={() => void pull()}>
                <RefreshCw size={11} /> Read Delivery Planning
              </button>
              <button type="button" className={primaryBtn} disabled={busy} onClick={() => setPaste("")}>
                <ClipboardPaste size={11} /> Paste Trip Report
              </button>
            </>
          )}
        </span>
      </div>

      {paste !== null && (
        <div className="space-y-2 rounded-md border border-border bg-surface p-3">
          <div className="text-[11.5px] text-ink-secondary">
            In the Trip Report tab, select the rows from Doc. No. to Helper 2 (the header row may come too), copy, and paste here.{replaceWarning}
          </div>
          <textarea className={`${inputCls} h-40 py-1 font-mono text-[11px]`} value={paste} onChange={(e) => setPaste(e.target.value)} aria-label="Trip Report rows" />
          <div className="flex justify-end gap-2">
            <button type="button" className={ghostBtn} disabled={busy} onClick={() => setPaste(null)}>
              Cancel
            </button>
            <button type="button" className={primaryBtn} disabled={busy || !paste.trim()} onClick={() => void importPaste()}>
              Import
            </button>
          </div>
        </div>
      )}

      {view === "summary" && people.some((p) => p.missed?.noAttendance && p.missed.override == null) && (
        <div className="rounded-md border border-border bg-surface px-3 py-2 text-[11.5px] text-ink-secondary">
          Some drivers have no punches this trip month, so their missed days read 0. Open the driver to enter the days missed without leave.
        </div>
      )}

      {d && d.rows.length > 0 && (
        <div className="grid grid-cols-5 gap-2 max-md:grid-cols-2">
          <Kpi label="Commission" value={fmtSen(d.totals.commissionSen)} sub={`${pct(d.rates.commission2Bps)} / ${pct(d.rates.commission3Bps)} by crew of 2 / 3`} />
          <Kpi label="Job allowances" value={fmtSen(d.totals.jobAllowanceSen)} />
          <Kpi label="Outstation" value={fmtSen(d.totals.outstationSen)} />
          <Kpi label="Overnight" value={fmtSen(d.totals.overnightSen)} />
          <Kpi
            label="Total"
            value={fmtSen(d.totals.commissionSen + d.totals.allowanceSen)}
            sub={`${allRows.length} rows: ${d.sources.map((s) => (SOURCE as Record<string, string>)[s] ?? s).join(", ")}${d.rates.legacy ? " · old rules" : ""}`}
          />
        </div>
      )}

      <TabStrip
        className="mb-0"
        value={view}
        onChange={(v) => setParam(v === "trips" ? { view: v } : { view: null, filter: null })}
        options={[
          { value: "summary", label: "Summary" },
          { value: "trips", label: "Trips", count: d ? allRows.length : undefined },
        ]}
      />
      {everyRow.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <FilterPills<TripFilter>
            options={[{ value: "problems", label: "To fix", count: problems.length }, { value: "all", label: "All trips", count: allRows.length }, ...pills]}
            value={view === "trips" ? showing : ("" as TripFilter)}
            onChange={(v) => setParam({ view: "trips", filter: v === "problems" ? null : v })}
          />
          {d?.planningReadAt && <span className="text-[11px] text-ink-muted">Delivery Planning is read every night; last {formatDateTime(d.planningReadAt)}</span>}
        </div>
      )}

      {view === "summary" && (
        <DataTable<TripPersonPay>
          tableId="hr-trip-pay-people"
          columns={personCols}
          rows={d ? people : null}
          loading={q.loading}
          error={q.error}
          emptyLabel="No trip rows for this month yet. Paste the Trip Report or read Delivery Planning."
          getRowKey={(p) => p.employeeId}
          onRowClick={(p) => setPerson(p)}
          exportName={`trip-pay-${month}`}
          exportXlsx
          exportSheet={() => ({ name: "Trip Pay" })}
        />
      )}
      {view === "trips" && (
        <>
          {showing === "problems" && problems.length > 0 && (
            <div className="rounded-md border border-border bg-surface px-3 py-2 text-[11.5px] text-ink-secondary">
              {problems.length} of {allRows.length} trips need a look, grouped by what is wrong. Comes from is the record to open and compare. Open a pill for what to do, or All trips for the rest.
            </div>
          )}
          {active && (
            <div className="rounded-md border border-border bg-surface px-3 py-2 text-[11.5px] text-ink-secondary">
              {active.hint}
              {(active.value === "names" || active.value === "outside") && <span className="font-semibold text-ink"> {redNamesText(rows)}</span>}
            </div>
          )}
          <DataTable<TripRowOut>
            tableId="hr-trip-rows"
            columns={rowCols}
            rows={d ? rows : null}
            loading={q.loading}
            error={q.error}
            emptyLabel={active ? "Nothing left here." : showing === "problems" && allRows.length > 0 ? `None of the ${allRows.length} trips has a problem the page can see. Open All trips to look through them.` : everyRow.length > 0 ? "Every trip this month is under Not in HR." : "No trip rows for this month yet. Paste the Trip Report or read Delivery Planning."}
            getRowKey={(r) => r.id}
            groupBanner={showing === "all"}
            groupBy={active ? undefined : showing === "problems" ? { key: "why", label: (v) => v } : { key: "run", label: (v) => labels.get(v) ?? v, action: checkRun }}
            exportName={`trip-rows-${month}`}
            exportXlsx
            exportSheet={() => ({ name: "Trip rows" })}
          />
        </>
      )}

      {editing && d && <RowDrawer row={editing === "new" ? null : editing} oldRules={d.rates.legacy != null} month={month} first={d.first} last={d.last} choosing={busy} choose={(r, use) => void choose(r, use)} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); q.reload(); }} />}
      {person && d && <PersonDrawer p={person} month={month} canEdit={canEdit} onClose={() => setPerson(null)} onSaved={() => { setPerson(null); q.reload(); }} />}
      {rates && <TripRatesDrawer onClose={() => setRates(false)} onSaved={() => q.reload()} />}
      </div>
    </>
  );
}

function RowDrawer({ row, oldRules, month, first, last, choosing, choose, onClose, onSaved }: { row: TripRowOut | null; oldRules: boolean; month: string; first: string; last: string; choosing: boolean; choose: (r: TripRowOut, use: "planning" | "mine") => void; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    tripDate: row?.tripDate ?? (todayMY() <= last && todayMY() >= first ? todayMY() : last),
    docNo: row?.docNo ?? "",
    transferTo: row?.transferTo ?? "",
    refNo: row?.refNo ?? "",
    jobType: (row?.jobType ?? "DELIVERY_ORDER") as TripJobType,
    eventType: (row?.eventType ?? "") as TripEventType | "",
    localTotal: row ? rmFromSen(row.localTotalSen) : "",
    allowanceOverride: row?.allowanceOverrideSen != null ? rmFromSen(row.allowanceOverrideSen) : "",
    overnightOverride: row?.overnightOverrideSen != null ? rmFromSen(row.overnightOverrideSen) : "",
    state: row?.state ?? "",
    postcode: row?.postcode ?? "",
    lorryPlate: row?.lorryPlate ?? "",
    driver1: row?.driver1.name ?? "",
    driver2: row?.driver2.name ?? "",
    helper1: row?.helper1.name ?? "",
    helper2: row?.helper2.name ?? "",
  });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));
  const save = async () => {
    const localTotalSen = senFromRm(f.localTotal);
    if (!(localTotalSen >= 0)) {
      toast.error("Local Total must be RM 0.00 or more.");
      return;
    }
    const allowanceOverrideSen = f.jobType === "DELIVERY_ORDER" || f.allowanceOverride.trim() === "" ? null : senFromRm(f.allowanceOverride);
    if (allowanceOverrideSen != null && !(allowanceOverrideSen >= 0)) {
      toast.error("Allowance must be RM 0.00 or more, or left blank.");
      return;
    }
    const overnightOverrideSen = f.overnightOverride.trim() === "" ? null : senFromRm(f.overnightOverride);
    if (overnightOverrideSen != null && !(overnightOverrideSen >= 0)) {
      toast.error("Overnight must be RM 0.00 or more, or left blank.");
      return;
    }
    setBusy(true);
    try {
      const body = { ...f, eventType: isFairJob(f.jobType) && f.eventType ? f.eventType : null, localTotalSen, allowanceOverrideSen, overnightOverrideSen };
      if (row) await api.patch(`${HR}/trip-pay/rows/${row.id}`, body);
      else await api.post(`${HR}/trip-pay/rows`, body);
      toast.success(row ? "Row updated" : "Row added");
      onSaved();
    } catch (e) {
      toast.error(errText(e, "Could not save the row."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ResizableDrawer
      onClose={onClose}
      title={row ? "Edit trip row" : "Add trip row"}
      subtitle={`Trip month ${month}: ${formatDate(first)} to ${formatDate(last)}`}
      storageKey="hr-trip-row-drawer"
      defaultWidth={460}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={ghostBtn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={primaryBtn} disabled={busy || !f.driver1.trim()} onClick={() => void save()}>
            Save
          </button>
        </div>
      }
    >
      {row && <PlanningSection r={row} canEdit busy={busy || choosing} choose={choose} />}
      <div className="grid grid-cols-2 gap-3 p-3 max-sm:grid-cols-1">
        <Field label="Date">
          <DateField fullWidth value={f.tripDate} onChange={(iso) => set("tripDate", iso)} aria-label="Date" />
        </Field>
        <Field label="Job type">
          <select className={inputCls} value={f.jobType} onChange={(e) => set("jobType", e.target.value)}>
            {TRIP_JOB_TYPES.map((k) => (
              <option key={k} value={k}>
                {TRIP_JOB_LABEL[k]}
              </option>
            ))}
          </select>
        </Field>
        {isFairJob(f.jobType) && (
          <Field label="Event type" hint="Unknown pays the Exhibition rate.">
            <select className={inputCls} value={f.eventType} onChange={(e) => set("eventType", e.target.value)}>
              <option value="">Unknown</option>
              {TRIP_EVENT_TYPES.map((k) => (
                <option key={k} value={k}>
                  {TRIP_EVENT_LABEL[k]}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Doc No.">
          <input className={inputCls} value={f.docNo} onChange={(e) => set("docNo", e.target.value)} />
        </Field>
        <Field label="Transfer To (DO)">
          <input className={inputCls} value={f.transferTo} onChange={(e) => set("transferTo", e.target.value)} />
        </Field>
        <Field label="Ref No.">
          <input className={inputCls} value={f.refNo} onChange={(e) => set("refNo", e.target.value)} />
        </Field>
        <Field label="Local Total (RM)" hint="A Delivery order's counts toward the driver's commission.">
          <input className={inputCls} value={f.localTotal} onChange={(e) => set("localTotal", e.target.value)} inputMode="decimal" />
        </Field>
        {f.jobType !== "DELIVERY_ORDER" && (
          <Field label="Allowance (RM)" hint="Blank = the rate card. Fill to hand-set this row's allowance (e.g. a night fair).">
            <input className={inputCls} value={f.allowanceOverride} onChange={(e) => set("allowanceOverride", e.target.value)} inputMode="decimal" placeholder="Rate card" />
          </Field>
        )}
        {!oldRules && (
          <Field label="Overnight per person (RM)" hint="Blank = from the punches. Fill to pay each person on this row that amount for the night; 0 pays none.">
            <input className={inputCls} value={f.overnightOverride} onChange={(e) => set("overnightOverride", e.target.value)} inputMode="decimal" placeholder="From punches" />
          </Field>
        )}
        <Field label="State" hint="Decides the outstation allowance.">
          <input className={inputCls} value={f.state} onChange={(e) => set("state", e.target.value)} placeholder="Johor" />
        </Field>
        <Field label="Postcode">
          <input className={inputCls} value={f.postcode} onChange={(e) => set("postcode", e.target.value)} inputMode="numeric" />
        </Field>
        <Field label="Lorry">
          <input className={inputCls} value={f.lorryPlate} onChange={(e) => set("lorryPlate", e.target.value)} />
        </Field>
        <Field label="Driver">
          <input className={inputCls} value={f.driver1} onChange={(e) => set("driver1", e.target.value)} placeholder="AMIR" />
        </Field>
        <Field label="Driver 2">
          <input className={inputCls} value={f.driver2} onChange={(e) => set("driver2", e.target.value)} />
        </Field>
        <Field label="Helper 1">
          <input className={inputCls} value={f.helper1} onChange={(e) => set("helper1", e.target.value)} />
        </Field>
        <Field label="Helper 2">
          <input className={inputCls} value={f.helper2} onChange={(e) => set("helper2", e.target.value)} />
        </Field>
      </div>
    </ResizableDrawer>
  );
}

const AMOUNT_FIELDS: readonly { key: keyof TripAmounts; label: string }[] = [
  { key: "commissionSen", label: "Commission (RM)" },
  { key: "jobAllowanceSen", label: "Job allowances (RM)" },
  { key: "outstationSen", label: "Outstation (RM)" },
  { key: "overnightSen", label: "Overnight (RM)" },
];

function AmountsForm({ p, month, onSaved }: { p: TripPersonPay; month: string; onSaved: () => void }) {
  const toast = useToast();
  const computed = p.handSet?.computed ?? { commissionSen: p.commission.amountSen, jobAllowanceSen: p.jobAllowanceSen, outstationSen: p.outstationSen, overnightSen: p.overnightSen };
  const initial = (k: keyof TripAmounts) => {
    const v = p.handSet?.set[k];
    return v == null ? "" : rmFromSen(v);
  };
  const [f, setF] = useState<Record<keyof TripAmounts, string>>({
    commissionSen: initial("commissionSen"),
    jobAllowanceSen: initial("jobAllowanceSen"),
    outstationSen: initial("outstationSen"),
    overnightSen: initial("overnightSen"),
  });
  const [note, setNote] = useState(p.handSet?.note ?? "");
  const [busy, setBusy] = useState(false);
  const save = async (clear: boolean) => {
    const set: TripAmounts = { commissionSen: null, jobAllowanceSen: null, outstationSen: null, overnightSen: null };
    if (!clear) {
      for (const { key, label } of AMOUNT_FIELDS) {
        if (f[key].trim() === "") continue;
        const sen = senFromRm(f[key]);
        if (!(sen >= 0)) {
          toast.error(`${label.replace(" (RM)", "")} must be RM 0.00 or more, or left blank.`);
          return;
        }
        set[key] = sen;
      }
    }
    setBusy(true);
    try {
      await api.put(`${HR}/trip-pay/amounts`, { employeeId: p.employeeId, month, ...set, note });
      toast.success(Object.values(set).every((v) => v == null) ? "Amounts are worked out again" : "Amounts saved");
      onSaved();
    } catch (e) {
      toast.error(errText(e, "Could not save the amounts."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="space-y-2">
      <h3 className="text-[10.5px] font-bold uppercase tracking-brand text-ink-muted">Edit amounts</h3>
      <div className="text-[11.5px] text-ink-secondary">Blank = as worked out. An amount typed here is what the payslip pays for the month, and stays until it is cleared.</div>
      <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
        {AMOUNT_FIELDS.map(({ key, label }) => (
          <Field key={key} label={label} hint={`Worked out: ${fmtSen(computed[key])}`}>
            <input className={inputCls} value={f[key]} onChange={(e) => setF((x) => ({ ...x, [key]: e.target.value }))} inputMode="decimal" placeholder={rmFromSen(computed[key])} />
          </Field>
        ))}
      </div>
      <Field label="Note">
        <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <div className="flex justify-end gap-2">
        {p.handSet && (
          <button type="button" className={ghostBtn} disabled={busy} onClick={() => void save(true)}>
            Clear all
          </button>
        )}
        <button type="button" className={primaryBtn} disabled={busy} onClick={() => void save(false)}>
          Save amounts
        </button>
      </div>
    </section>
  );
}

function PersonDrawer({ p, month, canEdit, onClose, onSaved }: { p: TripPersonPay; month: string; canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [days, setDays] = useState(p.missed?.override != null ? String(p.missed.override) : "");
  const [note, setNote] = useState(p.missed?.note ?? "");
  const [busy, setBusy] = useState(false);
  const saveMissed = async (clear: boolean) => {
    const n = Number(days);
    if (!clear && (!Number.isInteger(n) || n < 0 || n > 31)) {
      toast.error("Missed days: a whole number from 0 to 31.");
      return;
    }
    setBusy(true);
    try {
      await api.put(`${HR}/trip-pay/missed`, { employeeId: p.employeeId, month, missedDays: clear ? null : n, note });
      toast.success(clear ? "Missed days follow the punches again" : "Missed days saved");
      onSaved();
    } catch (e) {
      toast.error(errText(e, "Could not save the missed days."));
    } finally {
      setBusy(false);
    }
  };
  const line = (label: string, value: string, sub?: string) => (
    <div className="py-0.5 text-[12px]">
      <div className="flex justify-between">
        <span className="text-ink-secondary">{label}</span>
        <span className="font-mono">{value}</span>
      </div>
      {sub && <div className="text-[10.5px] text-ink-muted">{sub}</div>}
    </div>
  );
  return (
    <ResizableDrawer
      onClose={onClose}
      title={
        <span>
          <span className="font-mono">{p.empNo}</span> {p.name}
        </span>
      }
      subtitle={`Trip month ${month} · ${p.drove ? "driver" : "helper"}`}
      storageKey="hr-trip-person-drawer"
      defaultWidth={460}
    >
      <div className="space-y-3 p-3">
        {canEdit && <AmountsForm p={p} month={month} onSaved={onSaved} />}
        {(p.drove || p.commission.setByHr) && (
          <section>
            <h3 className="mb-1 text-[10.5px] font-bold uppercase tracking-brand text-ink-muted">Commission</h3>
            {!p.commission.setByHr && p.commission.lines.map((l) => line(`${l.crew}-person crew: ${fmtSen(l.baseSen)} x ${pct(l.rateBps)}`, fmtSen(l.amountSen)))}
            {!p.commission.setByHr && p.commission.cutBps > 0 && line(`Rate cut for ${p.commission.missedDays} missed day(s)`, `-${pct(p.commission.cutBps)}`)}
            {line(p.commission.setByHr ? "Commission (set by HR)" : "Commission", fmtSen(p.commission.amountSen))}
          </section>
        )}
        <section>
          <h3 className="mb-1 text-[10.5px] font-bold uppercase tracking-brand text-ink-muted">Allowances</h3>
          {p.lines.length === 0 && <div className="text-[11.5px] text-ink-muted">None this month.</div>}
          {p.lines.map((l) => (
            <div key={l.key} className="border-b border-border/60 pb-1">
              {line(`${l.label} x ${l.count} @ ${fmtSen(l.unitSen)}`, fmtSen(l.amountSen), l.items.length ? undefined : l.dates.map(formatDate).join(", "))}
              {l.items.map((it, i) => (
                <div key={i} className="grid grid-cols-[72px_1fr_auto] gap-2 pl-2 text-[10.5px] text-ink-muted">
                  <span className="font-mono">{formatDate(it.date)}</span>
                  <span>{[it.docNo, it.job, it.state].filter(Boolean).join(" · ")}</span>
                  <span className="font-mono">{fmtSen(it.amountSen)}</span>
                </div>
              ))}
            </div>
          ))}
          {line("Total", fmtSen(p.totalSen))}
        </section>
        {p.drove && p.missed && (
          <section className="space-y-2">
            <h3 className="text-[10.5px] font-bold uppercase tracking-brand text-ink-muted">Missed working days</h3>
            <div className="text-[11.5px] text-ink-secondary">
              {p.missed.noAttendance
                ? "No punches this trip month, so the screen cannot tell. Enter the days missed without leave."
                : `From the punches: ${p.missed.dates.length} working day(s) with no hours and no leave keyed${p.missed.dates.length ? ` (${p.missed.dates.map(formatDate).join(", ")})` : ""}. Leave is keyed on the Attendance tab.`}
            </div>
            {canEdit && (
              <div className="grid grid-cols-[90px_1fr_auto] items-end gap-2">
                <Field label="Days">
                  <input className={inputCls} value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" />
                </Field>
                <Field label="Note">
                  <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="From Infotech" />
                </Field>
                <span className="flex gap-2 pb-0.5">
                  {p.missed.override != null && (
                    <button type="button" className={ghostBtn} disabled={busy} onClick={() => void saveMissed(true)}>
                      Use punches
                    </button>
                  )}
                  <button type="button" className={primaryBtn} disabled={busy || days.trim() === ""} onClick={() => void saveMissed(false)}>
                    Save
                  </button>
                </span>
              </div>
            )}
          </section>
        )}
      </div>
    </ResizableDrawer>
  );
}
