/* My pay (HC-0125 phase 4), from Hookka's worker pay screen: this month so
 * far (the same sums payroll will use, nothing stored) and the payslips HR
 * has approved, each savable as the PDF. A draft month is not shown: its
 * figures can still change. Hookka's estimate stopped at gross; this one
 * carries statutory and net, and says when tax is not worked out. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { formatDate } from "../lib/utils";
import { fmtSen } from "../../../shared/src/vendor/shared/format";
import { generatePayslipPdf } from "../pages/hr/payslipPdf";
import type { Payslip } from "../pages/hr/hrApi";
import { statutoryAgeNote, type StatutoryAge } from "../vendor/shared/hr-payroll";
import { otDayHours, otDayKind, otMultiplierRows, type OtDayDetail } from "../pages/hr/otDetail";

type Pay =
  | { linked: false }
  | {
      linked: true;
      employee: { empNo: string; name: string };
      period: string;
      estimate: {
        fullSalarySen: number;
        daysWorked: number;
        absentDays: number;
        absentDates: string[];
        absenceDeductionSen: number;
        daysAfterCycle: number;
        daysAfterCyclePaySen: number;
        shortHours: number;
        shortHourDeductionSen: number;
        otPaySen: number;
        otDays: OtDayDetail[];
        commissionSen: number;
        tripAllowanceSen: number;
        tripLines: { label: string; count: number; amountSen: number }[];
        allowances: { label: string; amountSen: number }[];
        grossSen: number;
        statutoryEmployeeSen: number;
        statutoryAge: StatutoryAge | null;
        pcbKnown: boolean;
        advanceSen: number;
        backpaySen: number;
        penaltySen: number;
        netSen: number;
      } | null;
      payslips: { period: string; status: string; grossSen: number; netSen: number }[];
    };

const monthName = (period: string) => {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-MY", { month: "long", year: "numeric", timeZone: "UTC" });
};

function Row({ label, value, tone }: { label: string; value: string; tone?: "neg" | "bold" }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", padding: "3px 0", fontSize: 13, fontWeight: tone === "bold" ? 700 : 400, color: tone === "neg" ? "var(--red)" : "var(--ink)" }}>
      <span style={{ color: tone === "bold" ? "var(--ink)" : "var(--mut)" }}>{label}</span>
      <span>{value}</span>
    </div>
  );
}

export function MyPayBody() {
  const q = useQuery<Pay>({ queryKey: ["attendance", "me", "pay"], queryFn: () => api.get<Pay>("/api/attendance/me/pay") });
  const [saving, setSaving] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const d = q.data;

  const save = async (period: string) => {
    setSaving(period);
    setErr(null);
    try {
      const r = await api.get<{ slip: Payslip }>(`/api/attendance/me/payslip/${period}`);
      await generatePayslipPdf([r.slip], { action: "save" });
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : "Could not open the payslip.");
    } finally {
      setSaving(null);
    }
  };

  if (q.isLoading) return <div style={{ color: "var(--mut)", fontSize: 13 }}>Loading...</div>;
  if (q.isError || !d) return <div className="card" style={{ padding: 14, color: "var(--red)", fontSize: 13 }}>Could not load your pay. Close this and open it again.</div>;
  if (!d.linked) return <div className="card" style={{ padding: 16, fontSize: 13 }}>Your account is not linked to an employee yet. Ask HR to link it.</div>;
  const e = d.estimate;
  return (
    <>
      {e && (
        <div className="card" style={{ padding: 16 }}>
          <div style={{ fontSize: 12, color: "var(--mut)" }}>{monthName(d.period)} so far · estimate</div>
          <div style={{ fontSize: 22, fontWeight: 800, color: "var(--ink)", margin: "4px 0 10px" }}>{fmtSen(e.netSen)}</div>
          {e.fullSalarySen > 0 && <Row label="Basic salary" value={fmtSen(e.fullSalarySen)} />}
          {e.daysAfterCyclePaySen > 0 && <Row label={`${e.daysAfterCycle} day(s) after the monthly cycle`} value={fmtSen(e.daysAfterCyclePaySen)} />}
          {e.absenceDeductionSen > 0 && <Row label={`Absent ${e.absentDays} day(s)`} value={`-${fmtSen(e.absenceDeductionSen)}`} tone="neg" />}
          {e.shortHourDeductionSen > 0 && <Row label={`Late / short ${e.shortHours} h`} value={`-${fmtSen(e.shortHourDeductionSen)}`} tone="neg" />}
          {(otMultiplierRows(e.otDays) ?? [{ label: `(${e.otDays.length} day(s))`, paySen: e.otPaySen }]).map((o) => o.paySen > 0 && <Row key={o.label} label={`Overtime ${o.label}`} value={fmtSen(o.paySen)} />)}
          {e.commissionSen > 0 && <Row label="Commission" value={fmtSen(e.commissionSen)} />}
          {e.tripLines.map((l) => (
            <Row key={l.label} label={`${l.label} x ${l.count}`} value={fmtSen(l.amountSen)} />
          ))}
          {e.allowances.map((a, i) => (
            <Row key={`${a.label}-${i}`} label={a.label} value={fmtSen(a.amountSen)} />
          ))}
          <Row label="Gross" value={fmtSen(e.grossSen)} tone="bold" />
          <Row label="EPF / SOCSO / SKBBK / EIS / tax" value={`-${fmtSen(e.statutoryEmployeeSen)}`} />
          {e.advanceSen > 0 && <Row label="Advance" value={`-${fmtSen(e.advanceSen)}`} />}
          {e.backpaySen > 0 && <Row label="Backpay (company advance)" value={`-${fmtSen(e.backpaySen)}`} />}
          {e.penaltySen > 0 && <Row label="Penalty" value={`-${fmtSen(e.penaltySen)}`} />}
          <Row label="Net so far" value={fmtSen(e.netSen)} tone="bold" />
          {e.absentDates.length > 0 && <div style={{ fontSize: 11.5, color: "var(--mut)", marginTop: 6 }}>Absent: {e.absentDates.map(formatDate).join(", ")}</div>}
          {e.otDays.length > 0 && (
            <div style={{ fontSize: 11.5, color: "var(--mut)", marginTop: 6 }}>
              Overtime by day
              {e.otDays.map((o) => (
                <div key={o.date} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "2px 0" }}>
                  <span>{formatDate(o.date)} {otDayKind(o)} {otDayHours(o)}</span>
                  {o.paySen !== undefined && <span>{fmtSen(o.paySen)}</span>}
                </div>
              ))}
            </div>
          )}
          {statutoryAgeNote(e.statutoryAge) && <div style={{ fontSize: 11.5, color: "var(--mut)", marginTop: 6 }}>{statutoryAgeNote(e.statutoryAge)}</div>}
          {!e.pcbKnown && <div style={{ fontSize: 11.5, color: "var(--warn, var(--hz-dk-warning-text, #9a6b00))", marginTop: 6 }}>Income tax is not worked out yet; HR is completing your tax details.</div>}
          <div style={{ fontSize: 11, color: "var(--mut)", marginTop: 8 }}>
            Changes until HR approves the month. A missed day counts as absent only after two working days. A month's pay runs from the 23rd of last month to the 22nd.
          </div>
        </div>
      )}
      <div style={{ marginTop: 18, fontSize: 11, fontWeight: 700, letterSpacing: 0.6, color: "var(--mut)", textTransform: "uppercase" }}>Payslips</div>
      {err && <div style={{ fontSize: 12, color: "var(--red)", marginTop: 6 }}>{err}</div>}
      {d.payslips.length === 0 && <div style={{ fontSize: 12.5, color: "var(--mut)", marginTop: 6 }}>No approved payslip yet.</div>}
      {d.payslips.map((p) => (
        <div key={p.period} className="card" style={{ padding: "10px 12px", marginTop: 8, display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--ink)" }}>{monthName(p.period)}</div>
            <div style={{ fontSize: 12, color: "var(--mut)" }}>
              Net {fmtSen(p.netSen)} · {p.status === "PAID" ? "paid" : "approved"}
            </div>
          </div>
          <button type="button" className="btn-ghost" style={{ width: "auto", flex: "none", padding: "0 16px" }} disabled={saving === p.period} onClick={() => void save(p.period)}>
            {saving === p.period ? "Opening..." : "PDF"}
          </button>
        </div>
      ))}
    </>
  );
}
