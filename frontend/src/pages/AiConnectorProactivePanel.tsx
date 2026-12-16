import type { AiConnectorViewer } from "./AiConnectorSlots";
import { AiConnectorAlerts, AiConnectorWeeklyReport } from "./AiConnectorAlerts";

/** System › AI Connector panel of the proactive work area: the alerts to the person responsible and the weekly report. */
export function AiConnectorProactivePanel(_props: { viewer: AiConnectorViewer }) {
  return (
    <div className="space-y-4">
      <AiConnectorAlerts />
      <AiConnectorWeeklyReport />
    </div>
  );
}
