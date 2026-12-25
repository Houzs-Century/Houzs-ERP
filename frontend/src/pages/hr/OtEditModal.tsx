/* HR's own overtime figure (owner 2026-12-25): change a claim's window, add one
 * nobody reported, or take back a confirmed one. Saving confirms it. */
import { useMemo, useState } from "react";
import { Clock } from "lucide-react";
import { ModalOverlay } from "../../components/scm-v2/DocumentRelationshipMapModal";
import { useToast } from "../../hooks/useToast";
import { formatDate } from "../../lib/utils";
import { todayMY } from "../../../../shared/src/vendor/shared/format";
import { Field, dangerBtn, errText, ghostBtn, inputCls, primaryBtn } from "../pos-admin/posAdminUi";
import { DateField } from "../../vendor/scm/components/DateField";
import { addOvertime, changeOvertime, unconfirmOvertime, useEmployees } from "./hrApi";

export type OtEditTarget = { id: number; employeeName: string; empNo: string; workDate: string; startMin: number; endMin: number; status: "PENDING" | "CONFIRMED" | "REJECTED" };

const hhmm = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const minOf = (s: string): number | null => {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** What the typed window comes to. An end at or before the start is the next day, as the server reads it. */
export function windowMinutes(start: string, end: string): number | null {
  const s = minOf(start);
  const e = minOf(end);
  if (s == null || e == null || s === e) return null;
  return e > s ? e - s : e + 1440 - s;
}

export function OtEditModal({ target, onClose, onSaved }: { target: OtEditTarget | "new"; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const claim = target === "new" ? null : target;
  const people = useEmployees();
  const [employeeId, setEmployeeId] = useState("");
  const [workDate, setWorkDate] = useState(claim?.workDate ?? "");
  const [start, setStart] = useState(claim ? hhmm(claim.startMin) : "");
  const [end, setEnd] = useState(claim ? hhmm(claim.endMin) : "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const options = useMemo(
    () => (people.data?.employees ?? []).filter((e) => !/driver/i.test(e.position)).sort((a, b) => a.name.localeCompare(b.name)),
    [people.data],
  );
  const mins = windowMinutes(start, end);
  const nextDay = mins != null && (minOf(end) ?? 0) <= (minOf(start) ?? 0);
  const ready = mins != null && reason.trim() !== "" && (claim != null || (employeeId !== "" && workDate !== ""));

  const run = async (job: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setProblem("");
    try {
      await job();
      toast.success(done);
      onSaved();
      onClose();
    } catch (e) {
      setProblem(errText(e, "Could not save the overtime."));
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    const body = { startHHMM: start, endHHMM: end, reason: reason.trim() };
    return claim
      ? run(() => changeOvertime(claim.id, body), "Overtime changed and confirmed")
      : run(() => addOvertime({ employeeId: Number(employeeId), workDate, ...body }), "Overtime added and confirmed");
  };

  const footer = (
    <div className="flex w-full items-center gap-2">
      {claim?.status === "CONFIRMED" && (
        <button type="button" className={dangerBtn} disabled={busy || !reason.trim()} onClick={() => void run(() => unconfirmOvertime(claim.id, reason.trim()), "Overtime rejected")}>
          Reject instead
        </button>
      )}
      <span className="flex-1" />
      <button type="button" className={ghostBtn} disabled={busy} onClick={onClose}>Cancel</button>
      <button type="button" className={primaryBtn} disabled={busy || !ready} onClick={() => void save()}>{busy ? "Saving..." : "Save and confirm"}</button>
    </div>
  );

  return (
    <ModalOverlay open onClose={onClose} title={claim ? "Change overtime" : "Add overtime"} icon={<Clock size={16} />} size="sm" footer={footer}>
      <div className="flex flex-col gap-3 text-[12px]">
        {claim ? (
          <p className="text-ink">
            <span className="font-semibold">{claim.employeeName}</span> <span className="font-mono text-ink-muted">{claim.empNo}</span>, {formatDate(claim.workDate)}. Now {hhmm(claim.startMin)} to {hhmm(claim.endMin)}.
          </p>
        ) : (
          <>
            <Field label="Employee" hint="Drivers are paid by trip, so they are not listed.">
              <select className={inputCls} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
                <option value="">{people.loading && !people.data ? "Loading..." : "Pick an employee"}</option>
                {options.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.empNo})</option>)}
              </select>
            </Field>
            {people.error && <p className="text-err">{people.error}</p>}
            <Field label="OT date" hint="For work past midnight, use the day the overtime started.">
              <DateField fullWidth value={workDate} max={todayMY()} onChange={setWorkDate} aria-label="OT date" />
            </Field>
          </>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Start"><input type="time" className={inputCls} value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="End"><input type="time" className={inputCls} value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
        <p className="text-ink-secondary">
          {mins == null ? "Leave breaks out of these times, or they are paid too." : `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, "0")}m will be paid${nextDay ? ", ending the next day" : ""}. Leave out breaks.`}
        </p>
        <Field label="Reason">
          <input type="text" maxLength={300} className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Per OT form" />
        </Field>
        {!claim && <p className="text-ink-muted">If the punch made an unconfirmed figure for that day, this replaces it.</p>}
        {problem && <p role="alert" className="text-err">{problem}</p>}
      </div>
    </ModalOverlay>
  );
}
