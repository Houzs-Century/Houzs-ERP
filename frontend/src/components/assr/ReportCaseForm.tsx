import { lazy } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { LazySlot } from "../LazySlot";
import { Panel } from "../Panel";
import { useOpenDocInTab } from "../../lib/openDocInTab";
import { invalidateDeliveryProblems } from "../../vendor/scm/lib/delivery-problem-queries";

const NewCaseFromReport = lazy(() => import("../../pages/ServiceCases").then((m) => ({ default: m.NewCaseFromReport })));

/** What the service case button opens on every office screen that shows a delivery
 *  report: the filled New Service Case form over that screen. Cancel leaves the
 *  screen as it was; Create Case opens the case in its own tab, whose Back
 *  returns here. The phone twin is mobile/MobileReportCaseForm.tsx. */
export function ReportCaseForm({ issueId, onClose }: { issueId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const openDoc = useOpenDocInTab();
  return (
    <LazySlot
      resetKey={`report-case:${issueId}`}
      fallback={<Panel open onClose={onClose} title="New Service Case" width={560} centered><p className="text-[13px] text-ink-muted">Loading the form…</p></Panel>}
    >
      <NewCaseFromReport
        issueId={issueId}
        onClose={onClose}
        onCreated={(id) => {
          void invalidateDeliveryProblems(qc);
          onClose();
          openDoc(`/assr/${id}`);
        }}
      />
    </LazySlot>
  );
}
