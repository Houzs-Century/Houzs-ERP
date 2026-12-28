import { useSearchParams } from "react-router-dom";
import { LeaveBody } from "../mobile/MobileLeave";
import { OvertimeBody } from "../mobile/MobileOvertime";
import { PunchFixBody } from "../mobile/MobilePunchFix";
import { requestParam } from "../lib/rowInView";
import { HrPageHeader } from "./hr/HrPageHeader";

const KINDS = {
  leave: { title: "My leave", Body: LeaveBody },
  punch: { title: "My make-up punches", Body: PunchFixBody },
  ot: { title: "My overtime", Body: OvertimeBody },
};

export function MyRequests() {
  const [params] = useSearchParams();
  const kind = params.get("kind");
  const { title, Body } = KINDS[kind === "punch" || kind === "ot" ? kind : "leave"];
  return (
    <>
      <HrPageHeader eyebrow="HR" title={title} subtitle="What you asked for, and the answer" />
      <div className="hz-m" style={{ maxWidth: 560, padding: "16px 24px", background: "transparent" }}>
        <Body focusId={requestParam(params)} />
      </div>
    </>
  );
}
