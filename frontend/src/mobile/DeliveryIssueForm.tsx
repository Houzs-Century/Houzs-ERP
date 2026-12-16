import { useState } from "react";
import { DateField } from "../vendor/scm/components/DateField";
import { ALLOWED_SLIP_MIMES } from "../vendor/scm/lib/slip";
import { DELIVERY_ISSUE_KINDS, DELIVERY_ISSUE_MAX_PHOTOS, DELIVERY_ISSUE_NOTE_MAX } from "../vendor/scm/lib/delivery-issue-kinds";
import { activeProblemReasons, type ProblemReasonView } from "../vendor/scm/lib/delivery-problem-queries";
import {
  deliveryIssuesHeading, deliveryIssueSummary, issueAwaitsOperation, issueDecisionText, SERVICE_CASE_CREATE_PERMS,
  useDoDeliveryIssues, useSoDeliveryIssues, type DeliveryIssue, type DeliveryIssueDraft,
} from "../vendor/scm/lib/delivery-issue-queries";
import { useAuth } from "../auth/AuthContext";
import { MobileReportCaseForm } from "./MobileReportCaseForm";
import type { FlowNav } from "./relationship-map-model";
import { fmtDateTime } from "@2990s/shared";
import { todayMyt } from "../vendor/scm/lib/dates";

export const EMPTY_ISSUE_DRAFT: DeliveryIssueDraft = { kinds: [], note: "", photos: [], reattemptDate: "" };

/** The crew's problem form. `reasons`: the company's Problem list (its
    switched-on reasons are the choices); null = the fixed "Delivered with
    issue" list. `reattempt`: the stop did not go through, so it asks for the
    re-attempt date. */
export function DeliveryIssueForm({ value, onChange, disabled, reasons, reattempt }: {
  value: DeliveryIssueDraft; onChange: (d: DeliveryIssueDraft) => void; disabled: boolean;
  reasons: readonly ProblemReasonView[] | null; reattempt: boolean;
}) {
  const [photoError, setPhotoError] = useState<string | null>(null);
  const toggle = (k: string) => onChange({
    ...value, kinds: value.kinds.includes(k) ? value.kinds.filter((x) => x !== k) : [...value.kinds, k],
  });
  const choices = reasons
    ? activeProblemReasons(reasons).map((r) => ({ value: r.code, label: r.label, needsNote: r.needsNote }))
    : DELIVERY_ISSUE_KINDS.map((k) => ({ value: k.value as string, label: k.label as string, needsNote: k.value === "other" }));
  const noteFor = choices.find((k) => k.needsNote && value.kinds.includes(k.value));
  return (
    <div data-testid="delivery-issue-form" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div className="fld-l">What is wrong? (tick all that apply)</div>
      {choices.map((k) => {
        const on = value.kinds.includes(k.value);
        return (
          <label key={k.value} className="card" style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", cursor: "pointer", border: on ? "1.5px solid var(--red)" : "1px solid var(--line-card)" }}>
            <input type="checkbox" checked={on} disabled={disabled} onChange={() => toggle(k.value)} />
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--ink)" }}>{k.label}</span>
          </label>
        );
      })}
      <textarea
        value={value.note}
        disabled={disabled}
        maxLength={DELIVERY_ISSUE_NOTE_MAX}
        onChange={(e) => onChange({ ...value, note: e.target.value })}
        placeholder={noteFor ? `Describe the problem (required for ${noteFor.label})` : "Note for the office (optional)"}
        rows={2}
        style={{ width: "100%", fontFamily: "inherit", fontSize: 12.5, borderRadius: 8, padding: 8, border: "1px solid var(--line)" }}
      />
      {reattempt && (
        <label className="fld-l" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          Re-attempt date (optional)
          <DateField aria-label="Re-attempt date" value={value.reattemptDate} min={todayMyt()} disabled={disabled}
            onChange={(iso) => onChange({ ...value, reattemptDate: iso })} />
        </label>
      )}
      {reasons && <div className="fld-l">Photos (optional)</div>}
      <label className="btn-ghost" style={{ display: "block", textAlign: "center", cursor: disabled ? "default" : "pointer" }}>
        {value.photos.length ? "Add another problem photo" : "Take problem photo"}
        <input
          type="file"
          accept={ALLOWED_SLIP_MIMES.filter((m) => m.startsWith("image/")).join(",")}
          capture="environment"
          multiple
          disabled={disabled}
          style={{ display: "none" }}
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (!picked.length) return;
            if (picked.some((f) => !ALLOWED_SLIP_MIMES.includes(f.type as (typeof ALLOWED_SLIP_MIMES)[number]))) {
              setPhotoError("Please use JPEG, PNG or WebP photos.");
              return;
            }
            setPhotoError(null);
            onChange({ ...value, photos: [...value.photos, ...picked].slice(0, DELIVERY_ISSUE_MAX_PHOTOS) });
          }}
        />
      </label>
      {value.photos.map((f, i) => (
        <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--mut)" }}>
          <span className="tnum">{i + 1}. {f.name}</span>
          <button type="button" disabled={disabled} onClick={() => onChange({ ...value, photos: value.photos.filter((_, j) => j !== i) })}
            style={{ border: "none", background: "none", color: "var(--red)", fontFamily: "inherit", fontSize: 11, fontWeight: 700 }}>Remove</button>
        </div>
      ))}
      {photoError && <div style={{ fontSize: 10.5, color: "var(--red)" }}>{photoError}</div>}
    </div>
  );
}

/** The issues already reported on this delivery. The crew no longer opens the
 *  case (owner 2026-11-16); an unlinked report shows "Create service case" only
 *  to a user who may open cases (canCreateCase — the crew screens pass false),
 *  which opens the filled New Service Case form. `onOpenCase`: the Service Cases
 *  screen on one case, null for a person (or a crew screen) without it. */
export function MobileDeliveryIssues({ issues, canCreateCase, onOpenCase }: {
  issues: DeliveryIssue[] | undefined; canCreateCase: boolean; onOpenCase: ((id: number) => void) | null;
}) {
  const [caseFor, setCaseFor] = useState<string | null>(null);
  if (!issues?.length) return null;
  return (
    <div data-testid="delivery-issues" className="card" style={{ padding: 12, marginBottom: 12, borderLeft: "3px solid var(--red)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <span className="badge b-red">{deliveryIssuesHeading(issues)}</span>
      </div>
      {issues.map((i) => (
        <div key={i.id} style={{ fontSize: 12.5, padding: "4px 0", borderTop: "1px solid var(--line-card)" }}>
          <div style={{ fontWeight: 700, color: "var(--ink)" }}>{deliveryIssueSummary(i)}</div>
          {issueDecisionText(i) && <div style={{ fontSize: 11, fontWeight: 700, color: issueAwaitsOperation(i) ? "var(--red)" : "var(--mut)" }}>{issueDecisionText(i)}</div>}
          {i.note && <div style={{ color: "var(--ink)", whiteSpace: "pre-wrap" }}>{i.note}</div>}
          <div style={{ fontSize: 11, color: "var(--mut)" }} className="tnum">
            {fmtDateTime(i.reported_at)}
            {i.assr_no ? " · " : ""}
            {i.assr_no && <CaseNumber caseId={i.assr_case_id} text={`Service case ${i.assr_no}`} onOpenCase={onOpenCase} />}
            {i.photo_keys.length ? ` · ${i.photo_keys.length} photo${i.photo_keys.length === 1 ? "" : "s"}` : ""}
            {i.do_number ? ` · ${i.do_number}` : ""}
          </div>
          {!i.assr_no && canCreateCase && (
            <button
              type="button"
              onClick={() => setCaseFor(i.id)}
              style={{
                marginTop: 6, borderRadius: 8, border: "1px solid var(--red)", background: "none",
                color: "var(--red)", fontFamily: "inherit", fontSize: 12, fontWeight: 700,
                padding: "6px 10px", cursor: "pointer",
              }}
            >
              Create service case
            </button>
          )}
        </div>
      ))}
      {caseFor && <MobileReportCaseForm issueId={caseFor} onClose={() => setCaseFor(null)} onOpenCase={onOpenCase} />}
    </div>
  );
}

/** A report's case: opens it where the person has the Service Cases screen, plain words otherwise. */
export function CaseNumber({ caseId, text, onOpenCase }: { caseId: number | null; text: string; onOpenCase: ((id: number) => void) | null }) {
  if (caseId === null || !onOpenCase) return <>{text}</>;
  return (
    <button type="button" onClick={() => onOpenCase(caseId)}
      style={{ background: "none", border: 0, padding: 0, color: "var(--teal)", fontFamily: "inherit", fontSize: "inherit", fontWeight: 700, textDecoration: "underline" }}>
      {text}
    </button>
  );
}

const caseOpener = (nav: FlowNav | undefined): ((id: number) => void) | null =>
  nav?.can({ kind: "case", id: 0 }) ? (id) => nav.open({ kind: "case", id }) : null;

/** Mobile DO detail (MobileModuleDetail) — desktop twin DoDeliveryIssuesCard. */
export function MobileDoDeliveryIssues({ doId, nav }: { doId: string | null | undefined; nav: FlowNav | undefined }) {
  const { canAny } = useAuth();
  return <MobileDeliveryIssues issues={useDoDeliveryIssues(doId).data} canCreateCase={canAny(SERVICE_CASE_CREATE_PERMS)} onOpenCase={caseOpener(nav)} />;
}

/** Mobile SO detail (MobileSODetail) — desktop twin SoDeliveryIssuesCard. */
export function MobileSoDeliveryIssues({ docNo, nav }: { docNo: string | null | undefined; nav: FlowNav | undefined }) {
  const { canAny } = useAuth();
  return <MobileDeliveryIssues issues={useSoDeliveryIssues(docNo).data} canCreateCase={canAny(SERVICE_CASE_CREATE_PERMS)} onOpenCase={caseOpener(nav)} />;
}
