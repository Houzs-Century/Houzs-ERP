import type { AiConnectorViewer } from "./AiConnectorSlots";
import { AiConnectorAlerts } from "./AiConnectorAlerts";

/** System › AI Connector panel of the proactive work area (the Alerts tab): the alerts to the person responsible. The weekly report sits on the Activity tab. */
export function AiConnectorProactivePanel(_props: { viewer: AiConnectorViewer }) {
  return <AiConnectorAlerts />;
}
