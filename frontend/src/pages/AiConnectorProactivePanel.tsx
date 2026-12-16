import type { AiConnectorViewer } from "./AiConnectorSlots";
import { AiConnectorAlerts } from "./AiConnectorAlerts";

/** System › AI Connector panel of the proactive work area: the alerts to the person responsible (admin switches show for the admin only). */
export function AiConnectorProactivePanel(_props: { viewer: AiConnectorViewer }) {
  return <AiConnectorAlerts />;
}
