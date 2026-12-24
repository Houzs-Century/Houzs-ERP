import type { ToolRegisterCtx, ToolServer } from "./mcp-tool-slots";
import { myAlertsAnswer } from "./mcp-alerts-run";
import { PROPOSE_FROM_DOCUMENT_TOOL, proposeFromDocument } from "./mcp-doc-intake";
import { PROPOSE_ATTACHMENT_TOOL, proposeAttachment, registerAttachmentTargets } from "./mcp-attachments";
import { PROPOSE_LINE_PHOTO_TOOL, proposeLinePhoto, registerLinePhotoTarget } from "./mcp-line-photos";

/** The my_alerts tool definition (read-only). */
export const MY_ALERTS_TOOL = {
  name: "my_alerts",
  title: "My alerts (quick answer)",
  description:
    "The alerts the ERP has for THIS person right now, in one call: their sales orders past the delivery date and sales invoices unpaid 30+ days (salesperson), purchase orders late from the supplier (the person who raised them) and service cases past their deadline (the person assigned). Only the types the admin switched on, only documents the person can open with their own login, in their own company. No money. Read-only.",
  inputSchema: { type: "object", properties: { company: { type: "string", enum: ["HOUZS", "2990"], description: "Only this company's documents (default: every company the person works in)" } }, additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

/** Registers the AI Connector tools of the proactive work area. Called once by routes/mcp.ts. */
export function registerProactiveTools(server: ToolServer, _ctx: ToolRegisterCtx): void {
  server.tool(MY_ALERTS_TOOL, (deps) => myAlertsAnswer(deps));
  server.tool(PROPOSE_FROM_DOCUMENT_TOOL, (deps, _name, args) => proposeFromDocument(deps, args));
  registerAttachmentTargets();
  server.tool(PROPOSE_ATTACHMENT_TOOL, (deps, _name, args) => proposeAttachment(deps, args));
  registerLinePhotoTarget();
  server.tool(PROPOSE_LINE_PHOTO_TOOL, (deps, _name, args) => proposeLinePhoto(deps, args));
}
