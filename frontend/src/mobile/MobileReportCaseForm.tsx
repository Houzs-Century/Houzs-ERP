import { lazy } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { LazySlot } from "../components/LazySlot";
import { invalidateDeliveryProblems } from "../vendor/scm/lib/delivery-problem-queries";

const MobileNewCaseFromReport = lazy(() => import("./MobileServiceCase").then((m) => ({ default: m.MobileNewCaseFromReport })));

/** The service case button of a delivery report on the phone: the filled New
 *  Service Case form over the screen it was pressed on (desktop twin
 *  components/assr/ReportCaseForm.tsx). `onOpenCase` null: this person has no
 *  Service Cases screen, so the report itself names the case once it is open. */
export function MobileReportCaseForm({ issueId, onClose, onOpenCase }: {
  issueId: string; onClose: () => void; onOpenCase: ((id: number) => void) | null;
}) {
  const qc = useQueryClient();
  return (
    <LazySlot
      resetKey={`report-case:${issueId}`}
      fallback={<div className="sheet-bd"><div className="sheet" style={{ padding: 18, fontSize: 12.5, color: "var(--mut)" }}>Loading the form…</div></div>}
    >
      <MobileNewCaseFromReport
        issueId={issueId}
        onClose={onClose}
        onOpen={(id) => {
          void invalidateDeliveryProblems(qc);
          onOpenCase?.(id);
        }}
      />
    </LazySlot>
  );
}
