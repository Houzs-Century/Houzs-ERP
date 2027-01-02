import { useState } from "react";
import { fmtDate, fmtDateTime, fmtSen } from "@2990s/shared";

import { useAuth } from "../auth/AuthContext";
import { canOperateDeliveryOrders } from "../auth/salesAccess";
import {
  groupDeliveryProblems,
  groupUnpressed,
  nothingToDecide,
  problemChip,
  problemOutcome,
  unpressedCrew,
  UNPRESSED_HEADING,
  UNPRESSED_OPEN,
  unpressedTotalSen,
  useDeliveryProblemConfig,
  useDeliveryProblems,
  type DeliveryProblem,
  type ProblemTone,
  type UnpressedDelivery,
} from "../vendor/scm/lib/delivery-problem-queries";
import { useProblemDecisions } from "../pages/scm-v2/use-problem-decisions";
import { focusCard, useRowInView } from "../lib/rowInView";
import { CaseNumber } from "./DeliveryIssueForm";
import { MobileReportCaseForm } from "./MobileReportCaseForm";
import { FullPageButton } from "./FullPageButton";
import { dayWords } from "../components/PlainSheet";
import "./mobile.css";

const TONE: Record<ProblemTone, { bg: string; ink: string }> = {
  green: { bg: "rgba(22,105,95,.08)", ink: "var(--hz-dk-primary, #11564e)" },
  blue: { bg: "rgba(37,99,235,.08)", ink: "var(--hz-dk-learning, #1d4ed8)" },
  orange: { bg: "rgba(194,65,12,.09)", ink: "var(--hz-dk-err, #9a3412)" },
  amber: { bg: "rgba(161,106,46,.1)", ink: "var(--hz-dk-warning-text, #7a4f1f)" },
};

function ProblemCard({ p, focused, canSettle, onOpenSo, onOpenCase, onNewCase }: {
  p: DeliveryProblem; focused: boolean; canSettle: boolean; onOpenSo: (docNo: string) => void; onOpenCase: ((id: number) => void) | null; onNewCase: () => void;
}) {
  const { can, busy, doLabel, countDelivered, reschedule } = useProblemDecisions(p, canSettle);
  const chip = problemChip(p);
  return (
    <div data-testid="m-driver-problem" data-request-id={p.id} style={{ ...focusCard(focused), border: "1px solid var(--line)", borderRadius: 12, background: "var(--card)", padding: "11px 12px", marginBottom: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontFamily: "ui-monospace, monospace", fontWeight: 700, fontSize: 13 }}>{doLabel}</span>
        <span style={{ fontSize: 11, fontWeight: 700, borderRadius: 999, padding: "2px 8px", background: TONE[chip.tone].bg, color: TONE[chip.tone].ink }}>{chip.text}</span>
      </div>
      {(p.soDocNo ?? p.customer) && (
        <div style={{ marginTop: 3, fontSize: 12, color: "var(--mut)" }}>
          {p.soDocNo && (
            <button type="button" onClick={() => onOpenSo(p.soDocNo ?? "")} style={{ background: "none", border: 0, padding: 0, color: "var(--teal)", fontWeight: 600, fontSize: 12, fontFamily: "inherit" }}>
              {p.soDocNo}
            </button>
          )}
          {p.soDocNo && p.customer ? " · " : ""}
          {p.customer}
        </div>
      )}
      <div style={{ marginTop: 6, fontSize: 14, fontWeight: 700 }}>{p.labels.join(", ")}</div>
      {p.note && <div style={{ marginTop: 2, fontSize: 13, whiteSpace: "pre-wrap" }}>{p.note}</div>}
      <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--mut)" }}>
        {fmtDateTime(p.reportedAt)}
        {p.reportedBy ? ` by ${p.reportedBy}` : ""}
        {p.photoCount ? ` · ${p.photoCount} photo${p.photoCount === 1 ? "" : "s"}` : ""}
        {p.caseNo ? " · " : ""}
        {p.caseNo && <CaseNumber caseId={p.caseId} text={`Service case ${p.caseNo}`} onOpenCase={onOpenCase} />}
        {p.caseNo && p.caseStage ? ` (${p.caseStage})` : ""}
      </div>
      <div style={{ marginTop: 3, fontSize: 12, color: "var(--hz-c-ink-secondary, #4b5563)" }}>
        {problemOutcome(p)}
        {p.resolvedAt ? ` · ${fmtDateTime(p.resolvedAt)}` : ""}
        {p.resolvedBy ? ` by ${p.resolvedBy}` : ""}
      </div>
      {(can.count || can.openCase || can.reschedule) && (
        <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
          {can.count && (
            <button type="button" className="btn" disabled={busy} onClick={() => { void countDelivered(); }}>
              {p.holdsInvoice ? "Count as delivered" : "Mark handled"}
            </button>
          )}
          {can.openCase && (
            <button type="button" className="btn-ghost" disabled={busy} onClick={onNewCase}>
              Open service case
            </button>
          )}
          {can.reschedule && (
            <button type="button" className="btn-danger" disabled={busy} onClick={() => { void reschedule(); }}>
              Reschedule
            </button>
          )}
        </div>
      )}
      {!canSettle && p.state !== "handled" && (
        <div style={{ marginTop: 8, fontSize: 11.5, color: "var(--mut)" }}>Deciding needs the Delivery problems permission for your position.</div>
      )}
    </div>
  );
}

function UnpressedCards({ rows, onOpenSo, onOpenPod }: {
  rows: UnpressedDelivery[]; onOpenSo: (docNo: string) => void; onOpenPod: (doNumber: string) => void;
}) {
  const { user, can, pageAccess } = useAuth();
  const mayPress = canOperateDeliveryOrders(user, can, pageAccess);
  return (
    <section data-testid="m-unpressed-list" style={{ marginBottom: 16 }}>
      <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, lineHeight: 1.25 }}>{UNPRESSED_HEADING}</h2>
      <div className="tnum" style={{ margin: "3px 0 2px", fontSize: 13.5, fontWeight: 700 }}>
        {`${rows.length} deliver${rows.length === 1 ? "y" : "ies"} · ${fmtSen(unpressedTotalSen(rows))}`}
      </div>
      <div style={{ fontSize: 13, color: "var(--mut)", marginBottom: 12 }}>Not invoiced yet. Open each one and say if it was delivered or had a problem.</div>
      {groupUnpressed(rows).map((g) => (
        <div key={g.carrier}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, borderLeft: "2px solid var(--teal)", paddingLeft: 7, margin: "2px 0 8px", fontSize: 12.5, fontWeight: 700, color: "var(--hz-c-ink-secondary, #4b5563)" }}>
            {`${g.carrier} (${g.rows.length})`}<span className="tnum">{fmtSen(g.amountSen)}</span>
          </div>
          {g.rows.map((d) => (
            <div key={d.doId} data-testid="m-unpressed-delivery" style={{ border: "1px solid var(--line)", borderRadius: 12, background: "var(--card)", padding: "11px 12px", marginBottom: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, fontSize: 15, fontWeight: 800 }}>
                <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{d.customer ?? d.doNumber ?? "Delivery order"}</span>
                <span className="tnum" style={{ whiteSpace: "nowrap" }}>{fmtSen(d.amountSen)}</span>
              </div>
              <div style={{ marginTop: 3, fontSize: 13, fontWeight: 600 }}>{`Planned ${dayWords(d.dueDay)}`}</div>
              <div style={{ marginTop: 2, fontSize: 12.5, color: "var(--mut)" }}>{unpressedCrew(d)}</div>
              <div style={{ marginTop: 4, fontSize: 12.5, color: "var(--mut)" }}>
                {d.customer && <span style={{ fontFamily: "ui-monospace, monospace", fontWeight: 700 }}>{d.doNumber ?? "Delivery order"}</span>}
                {d.customer && d.soDocNo ? " · " : ""}
                {d.soDocNo && (
                  <button type="button" onClick={() => onOpenSo(d.soDocNo ?? "")} style={{ background: "none", border: 0, padding: 0, color: "var(--teal)", fontWeight: 700, fontSize: 12.5, fontFamily: "inherit" }}>
                    {d.soDocNo}
                  </button>
                )}
              </div>
              {mayPress && d.doNumber && (
                <button type="button" className="btn-ghost" style={{ width: "100%", marginTop: 10 }} onClick={() => onOpenPod(d.doNumber ?? "")}>{UNPRESSED_OPEN}</button>
              )}
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

/** Delivery problems on a phone (owner 2026-12-08): the twin of
 *  pages/scm-v2/DriverProblems.tsx, with the same list, words and decisions
 *  (use-problem-decisions.ts) as cards. Photos for a delivery marked without
 *  one are added on the desktop. */
export function MobileDriverProblems({ view, focusId, onView, onBack, onOpenSo, onOpenCase, onOpenPod }: {
  view: "open" | "done"; focusId: string | null; onView: (view: "open" | "done") => void;
  onBack: () => void; onOpenSo: (docNo: string) => void; onOpenCase: ((id: number) => void) | null; onOpenPod: (doNumber: string) => void;
}) {
  const [caseFor, setCaseFor] = useState<string | null>(null);
  const list = useDeliveryProblems(view);
  const data = list.data;
  useRowInView(focusId, !!data);
  const reasons = useDeliveryProblemConfig(true).data?.reasons ?? null;
  return (
    <div className="hz-m" style={{ position: "relative", display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <header className="hdr">
        <div className="hdr-row">
          <div>
            <button onClick={onBack} className="back" style={{ marginBottom: 4 }}>
              <span className="chev">‹</span> Back
            </button>
            <div className="eyebrow">Logistics</div>
            <div className="scr-title">Delivery Problems</div>
          </div>
          <FullPageButton />
        </div>
        <div className="chips" style={{ marginTop: 11 }}>
          {(["open", "done"] as const).map((v) => (
            <button key={v} onClick={() => onView(v)} className={view === v ? "chip on" : "chip"} aria-pressed={view === v}>
              {v === "open" ? "To decide" : "Decided"}
            </button>
          ))}
        </div>
      </header>

      <div className="scroll hz-scroll" style={{ padding: 14, paddingBottom: 40 }}>
        {data && !data.flow.enabled && (
          <div style={{ border: "1px solid var(--line)", borderRadius: 10, padding: 11, fontSize: 12, marginBottom: 12, background: "var(--card)" }}>
            The delivery to invoice flow is off, so nothing here raises a sales invoice.
          </div>
        )}
        {list.isError && <div style={{ fontSize: 12, color: "var(--red, #b91c1c)", marginBottom: 12 }}>The reports could not be loaded.</div>}
        {list.isLoading && <div style={{ fontSize: 12, color: "var(--mut)" }}>Loading reports...</div>}
        {data && nothingToDecide(data) && (
          <div style={{ fontSize: 12, color: "var(--mut)" }}>{view === "open" ? "Nothing to decide." : "No decided reports yet."}</div>
        )}
        {data && groupDeliveryProblems(data.problems, reasons).map((g) => (
          <section key={g.key} data-testid="m-problem-group" style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 14.5, fontWeight: 800 }}>{`${g.title} (${g.count})`}</div>
            <div style={{ fontSize: 11.5, color: "var(--mut)", marginBottom: 8 }}>{g.hint}</div>
            {g.byProblem.map((b) => (
              <div key={b.code}>
                <div style={{ borderLeft: "2px solid var(--teal)", paddingLeft: 7, margin: "2px 0 8px", fontSize: 12.5, fontWeight: 700, color: "var(--hz-c-ink-secondary, #4b5563)" }}>
                  {`${b.label} (${b.problems.length})`}
                </div>
                {b.problems.map((p) => <ProblemCard key={p.id} p={p} focused={p.id === focusId} canSettle={data.canSettle} onOpenSo={onOpenSo} onOpenCase={onOpenCase} onNewCase={() => setCaseFor(p.id)} />)}
              </div>
            ))}
          </section>
        ))}
        {data && data.unpressed.length > 0 && <UnpressedCards rows={data.unpressed} onOpenSo={onOpenSo} onOpenPod={onOpenPod} />}
        {data && view === "open" && data.noPhoto.length > 0 && (
          <div style={{ border: "1px solid var(--line)", borderRadius: 10, padding: 11, fontSize: 12, marginTop: 6, background: "var(--card)" }}>
            {data.noPhoto.length} deliver{data.noPhoto.length === 1 ? "y is" : "ies are"} marked delivered without a photo, so not invoiced. Add the photos on the desktop Delivery Problems page.
          </div>
        )}
      </div>
      {caseFor && <MobileReportCaseForm issueId={caseFor} onClose={() => setCaseFor(null)} onOpenCase={onOpenCase} />}
    </div>
  );
}

export default MobileDriverProblems;
