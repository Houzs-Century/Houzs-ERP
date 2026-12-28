import { useState } from "react";
import { api } from "../../api/client";
import { useToast } from "../../hooks/useToast";
import { formatDate } from "../../lib/utils";
import { errText, ghostBtn, inputCls, primaryBtn } from "../pos-admin/posAdminUi";
import { minutesLabel } from "./attendanceTransactionRules";
import { HR, useLateDays, type LateDay } from "./hrApi";

/** The late days behind a payslip. HR may reduce or cancel one, with a reason, until the month is finalised. */
export function LateDaysSection({ period, employeeId, onAdjusted }: { period: string; employeeId: number; onAdjusted: () => void }) {
  const q = useLateDays(period, employeeId);
  const toast = useToast();
  const [edit, setEdit] = useState<{ workDate: string; minutes: string; reason: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const d = q.data;

  const save = async (workDate: string, lateMin: number | null, reason: string) => {
    setBusy(true);
    try {
      await api.put(`${HR}/late-days`, { employeeId, workDate, lateMin, reason });
      toast.success(lateMin === null ? "Lateness back to the punch" : "Lateness adjusted");
      setEdit(null);
      q.reload();
      onAdjusted();
    } catch (e) {
      toast.error(errText(e, "Could not adjust the lateness."));
    } finally {
      setBusy(false);
    }
  };
  const canEdit = !!d?.canManage && !d.locked;
  const start = (day: LateDay) => setEdit({ workDate: day.workDate, minutes: String(day.adjustment?.lateMin ?? 0), reason: day.adjustment?.reason ?? "" });

  return (
    <section aria-label="Late days">
      <h3 className="mb-1 text-[10.5px] font-bold uppercase tracking-brand text-ink-muted">Late days</h3>
      {q.error && <p className="text-[12px] text-err">Could not load the late days. {q.error}</p>}
      {!d && !q.error && <p className="text-[12px] text-ink-muted">Loading...</p>}
      {d && (
        <>
          <p className={`mb-1 text-[12px] ${d.lateDays > d.forfeitOver ? "text-err" : "text-ink-secondary"}`}>
            {d.lateDays} late {d.lateDays === 1 ? "day" : "days"} from {formatDate(d.from)} to {formatDate(d.to)}. Late from {d.lateFromMin} min; more than {d.forfeitOver} days means no attendance allowance.
          </p>
          {d.days.map((day) => (
            <div key={day.workDate} className="border-t border-border py-1.5 text-[12px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-secondary">
                  {formatDate(day.workDate)} <span className="font-mono">in {day.clockIn}, shift {day.shiftStart}</span>
                </span>
                <span className="flex items-center gap-2">
                  {day.adjustment && <span className="font-mono text-ink-muted line-through">{minutesLabel(day.punchLateMin)}</span>}
                  <span className={`font-mono ${day.lateMin > 0 ? "text-time" : "text-ink-muted"}`}>{day.lateMin > 0 ? minutesLabel(day.lateMin) : "Not late"}</span>
                  {canEdit && edit?.workDate !== day.workDate && (
                    <button type="button" className={ghostBtn} disabled={busy} aria-label={`Adjust ${formatDate(day.workDate)}`} onClick={() => start(day)}>Adjust</button>
                  )}
                </span>
              </div>
              {day.adjustment && <div className="text-[11px] text-ink-muted">{day.adjustment.reason}{day.adjustment.byName ? ` - ${day.adjustment.byName}` : ""}</div>}
              {edit?.workDate === day.workDate && (
                <div className="mt-1.5 flex flex-wrap items-end gap-2">
                  <label className="w-[110px] text-[11px] text-ink-muted">Late minutes
                    <input type="number" min={0} max={day.punchLateMin - 1} className={inputCls} value={edit.minutes} onChange={(e) => setEdit({ ...edit, minutes: e.target.value })} />
                  </label>
                  <label className="min-w-[160px] flex-1 text-[11px] text-ink-muted">Reason
                    <input type="text" maxLength={300} className={inputCls} value={edit.reason} onChange={(e) => setEdit({ ...edit, reason: e.target.value })} />
                  </label>
                  <button type="button" className={primaryBtn} disabled={busy || edit.minutes.trim() === "" || !edit.reason.trim()} onClick={() => void save(day.workDate, Number(edit.minutes), edit.reason)}>Save</button>
                  {day.adjustment && <button type="button" className={ghostBtn} disabled={busy} onClick={() => void save(day.workDate, null, "")}>Undo</button>}
                  <button type="button" className={ghostBtn} disabled={busy} onClick={() => setEdit(null)}>Cancel</button>
                </div>
              )}
            </div>
          ))}
          {canEdit && d.days.length > 0 && <p className="mt-1 text-[11px] text-ink-muted">0 minutes cancels the lateness. The payslip is worked out again when you save.</p>}
          {d.locked && d.days.length > 0 && <p className="mt-1 text-[11px] text-ink-muted">This month is finalised. Set it back to draft to change lateness.</p>}
        </>
      )}
    </section>
  );
}
