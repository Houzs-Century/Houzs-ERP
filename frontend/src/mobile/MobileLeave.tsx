import { useState } from "react";
import { useUnsavedWork } from "../lib/unsavedWork";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { dayWords } from "../components/PlainSheet";
import { todayMyt } from "../vendor/scm/lib/dates";
import { DateField } from "../vendor/scm/components/DateField";
import { fmtRm } from "../pages/hr/hrApi";
import { LEAVE_URL, LeaveAttachmentLinks, LeaveFilePicker, leaveDraftProblem, leaveGroups, leaveLabel, submitLeave, type LeaveItem, type LeaveOption } from "../pages/hr/leaveShared";
import { focusCard, useRowInView } from "../lib/rowInView";
import { useRequestReview } from "./useRequestReview";
import "./mobile.css";

type LeaveType = LeaveOption;
type LrStatus = "PENDING" | "APPROVED" | "REJECTED";
type LrItem = LeaveItem & { status: LrStatus };
type LrPending = LrItem & { employeeName: string; empNo: string };
type LrData = { types: LeaveType[]; canApprove: boolean; mine: LrItem[]; pending: LrPending[] };

const rangeLabel = (c: { startDate: string; endDate: string }) => (c.startDate === c.endDate ? dayWords(c.startDate) : `${dayWords(c.startDate)} - ${dayWords(c.endDate)}`);
const STATUS_TONE: Record<LrStatus, string> = { PENDING: "var(--warn, var(--hz-dk-warning-text, #9a6b00))", APPROVED: "var(--green)", REJECTED: "var(--red)" };
const STATUS_TEXT: Record<LrStatus, string> = { PENDING: "Waiting for your supervisor", APPROVED: "Approved", REJECTED: "Rejected" };

export function LeaveBody({ focusId = null }: { focusId?: number | null }) {
  const qc = useQueryClient();
  const q = useQuery<LrData>({ queryKey: ["attendance", "leave"], queryFn: () => api.get<LrData>(LEAVE_URL), refetchInterval: 60_000 });
  const [leaveType, setLeaveType] = useState("ANNUAL_LEAVE");
  const [start, setStart] = useState(todayMyt());
  const [end, setEnd] = useState(todayMyt());
  const [reason, setReason] = useState("");
  const [amountRm, setAmountRm] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  useUnsavedWork(files.length > 0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const reload = () => void qc.invalidateQueries({ queryKey: ["attendance", "leave"] });
  const input: React.CSSProperties = { width: "100%", minHeight: 38, padding: "6px 10px", fontSize: 14, borderRadius: 8, border: "1px solid var(--border, var(--hz-dk-border, #d0d0d0))", background: "var(--app-bg)", color: "var(--ink)" };

  async function add() {
    setErr(null);
    const draft = { option, start, end: oneDay ? start : end, reason, amountRm, files };
    const problem = leaveDraftProblem(draft);
    if (problem) {
      setErr(problem);
      return;
    }
    setBusy(true);
    try {
      await submitLeave(draft);
      setReason("");
      setAmountRm("");
      setFiles([]);
      reload();
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : "Could not send the leave request. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: number) {
    setErr(null);
    try {
      await api.del(`${LEAVE_URL}/${id}`);
      reload();
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : "Could not delete that request. Please try again.");
    }
  }
  const { sendingId, review: sendReview } = useRequestReview();
  async function review(id: number, decision: "approve" | "reject") {
    await sendReview(id, decision === "reject" ? "Reject this leave request?" : null, async (reason) => {
      setErr(null);
      try {
        await api.post(`${LEAVE_URL}/${id}/review`, { decision, reason });
        reload();
      } catch (e) {
        setErr(e instanceof Error && e.message ? e.message : "Could not update that request. Please try again.");
      }
    });
  }

  const data = q.data;
  useRowInView(focusId, !!data);
  const types = data?.types ?? [];
  const typeLabel = (c: LrItem) => `${leaveLabel(c, types)}${c.claimAmountSen != null ? ` · ${fmtRm(c.claimAmountSen)}` : ""}`;
  const option = types.find((t) => t.value === leaveType) ?? null;
  const oneDay = !!option && (option.half != null || option.claim);
  const canSave = !busy && !!option && !!start && (oneDay || (!!end && end >= start));

  return (
    <>
      {q.isLoading && <div style={{ color: "var(--mut)", fontSize: 13 }}>Loading...</div>}
      {q.isError && <div className="card" style={{ padding: 14, color: "var(--red)", fontSize: 13 }}>Could not load leave. Close this and open it again.</div>}
      {err && <div className="card" style={{ padding: 12, color: "var(--red)", fontSize: 13 }}>{err}</div>}

      <div className="card" style={{ padding: 14 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: "var(--ink)" }}>Apply for leave</div>
        <div style={{ fontSize: 11.5, color: "var(--mut)", marginTop: 2 }}>Pick the kind of leave and the days. Your supervisor approves it.</div>
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 8, marginTop: 10 }}>
          <label style={{ fontSize: 11.5, color: "var(--mut)" }}>
            Kind
            <select value={leaveType} onChange={(e) => setLeaveType(e.target.value)} style={{ ...input, marginTop: 3 }} aria-label="Kind of leave">
              {leaveGroups(types).map((g) => (
                <optgroup key={g.group} label={g.group}>
                  {g.options.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          {oneDay ? (
            <label style={{ fontSize: 11.5, color: "var(--mut)" }}>
              {option.claim ? "Receipt date" : "Day"}
              <div style={{ marginTop: 3 }}>
                <DateField value={start} onChange={(iso) => setStart(iso)} fullWidth aria-label={option.claim ? "Receipt date" : "Day of leave"} />
              </div>
            </label>
          ) : (
            <div style={{ display: "flex", gap: 8 }}>
              <label style={{ flex: 1, minWidth: 0, fontSize: 11.5, color: "var(--mut)" }}>
                First day
                <div style={{ marginTop: 3 }}>
                  <DateField value={start} onChange={(iso) => { setStart(iso); if (end < iso) setEnd(iso); }} fullWidth aria-label="First day of leave" />
                </div>
              </label>
              <label style={{ flex: 1, minWidth: 0, fontSize: 11.5, color: "var(--mut)" }}>
                Last day
                <div style={{ marginTop: 3 }}>
                  <DateField value={end} min={start} onChange={(iso) => setEnd(iso)} fullWidth aria-label="Last day of leave" />
                </div>
              </label>
            </div>
          )}
          {option?.claim && (
            <label style={{ fontSize: 11.5, color: "var(--mut)" }}>
              Amount (RM)
              <input type="text" inputMode="decimal" value={amountRm} placeholder="0.00" onChange={(e) => setAmountRm(e.target.value)} style={{ ...input, marginTop: 3 }} />
            </label>
          )}
          <label style={{ fontSize: 11.5, color: "var(--mut)" }}>
            Reason
            <input type="text" value={reason} maxLength={200} placeholder="e.g. family matter" onChange={(e) => setReason(e.target.value)} style={{ ...input, marginTop: 3 }} />
          </label>
          <div style={{ fontSize: 11.5, color: "var(--mut)" }}>
            {option?.needsAttachment ? "Attachments (required)" : "Attachments"}
            <div style={{ marginTop: 3, color: "var(--ink)" }}>
              <LeaveFilePicker compactRow={true} files={files} onChange={setFiles} buttonClassName="btn-ghost" hint={option?.needsAttachment ? (option.claim ? "Attach the receipt." : "Attach the medical certificate.") : "Photos or PDF, up to 5 files."} />
            </div>
          </div>
          <button type="button" className="btn" disabled={!canSave} onClick={() => void add()} style={{ minHeight: 44, fontSize: 14 }}>
            {busy ? "Sending..." : "Send leave request"}
          </button>
        </div>
      </div>

      <div style={{ marginTop: 18, fontSize: 11, fontWeight: 700, letterSpacing: 0.6, color: "var(--mut)", textTransform: "uppercase" }}>My leave</div>
      {data && data.mine.length === 0 && <div style={{ fontSize: 12.5, color: "var(--mut)", marginTop: 6 }}>None applied yet.</div>}
      {(data?.mine ?? []).map((c) => (
        <div key={c.id} data-request-id={c.id} className="card" style={{ padding: "10px 12px", marginTop: 8, fontSize: 12.5, ...focusCard(c.id === focusId) }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", columnGap: 8, color: "var(--ink)", fontWeight: 600 }}>
            <span>{typeLabel(c)}</span>
            <span>{rangeLabel(c)}</span>
          </div>
          {c.reason && <div style={{ color: "var(--mut)", marginTop: 2 }}>{c.reason}</div>}
          <div style={{ marginTop: 4 }}><LeaveAttachmentLinks item={c} className="btn-ghost" onError={setErr} /></div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
            <span style={{ color: STATUS_TONE[c.status], fontWeight: 600 }}>
              {STATUS_TEXT[c.status]}{c.status === "REJECTED" && c.rejectReason ? `: ${c.rejectReason}` : ""}{c.status === "APPROVED" && c.payrollPeriod ? ` · paid with ${c.payrollPeriod} salary` : ""}
            </span>
            {c.status === "PENDING" && (
              <button type="button" className="btn-ghost" onClick={() => void remove(c.id)} style={{ width: "auto", flex: "none", minHeight: 36, fontSize: 12.5, padding: "0 14px" }}>
                Delete
              </button>
            )}
          </div>
        </div>
      ))}

      {data?.canApprove && (
        <>
          <div style={{ marginTop: 22, fontSize: 11, fontWeight: 700, letterSpacing: 0.6, color: "var(--mut)", textTransform: "uppercase" }}>To approve</div>
          {data.pending.length === 0 && <div style={{ fontSize: 12.5, color: "var(--mut)", marginTop: 6 }}>Nothing waiting.</div>}
          {data.pending.map((c) => (
            <div key={c.id} data-request-id={c.id} className="card" style={{ padding: "10px 12px", marginTop: 8, fontSize: 12.5, ...focusCard(c.id === focusId) }}>
              <div style={{ display: "flex", justifyContent: "space-between", color: "var(--ink)", fontWeight: 600 }}>
                <span>{c.empNo} · {c.employeeName}</span>
                <span>{rangeLabel(c)}</span>
              </div>
              <div style={{ color: "var(--mut)", marginTop: 2 }}>{typeLabel(c)}{c.reason ? ` · ${c.reason}` : ""}</div>
              <div style={{ marginTop: 4 }}><LeaveAttachmentLinks item={c} className="btn-ghost" onError={setErr} /></div>
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <button type="button" className="btn" disabled={sendingId !== null} onClick={() => void review(c.id, "approve")} style={{ flex: 1, minHeight: 36, fontSize: 13 }}>
                  {sendingId === c.id ? "Working..." : "Approve"}
                </button>
                <button type="button" className="btn-ghost" disabled={sendingId !== null} onClick={() => void review(c.id, "reject")} style={{ flex: 1, minHeight: 36, fontSize: 13 }}>
                  Reject
                </button>
              </div>
            </div>
          ))}
        </>
      )}
    </>
  );
}
