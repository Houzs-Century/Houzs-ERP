import { api } from "../api/client";

export type PortalLinkKind = "customer" | "supplier";

export const STOP_LINK: Record<PortalLinkKind, { title: string; body: string; done: string }> = {
  customer: {
    title: "Stop the customer link?",
    body: "Every customer and salesperson link already sent for this case stops opening. You can make a new link afterwards.",
    done: "The customer and salesperson links no longer open.",
  },
  supplier: {
    title: "Stop the supplier link?",
    body: "Every supplier link already sent for this case stops opening. You can make a new link afterwards.",
    done: "The supplier link no longer opens.",
  },
};

export const stopPortalLinks = (caseId: number, kind: PortalLinkKind) =>
  api.del(`/api/assr/${caseId}/${kind === "supplier" ? "supplier-link" : "track-link"}`);

export const portalCaseUrl = (caseNo: string, token: string) =>
  `${window.location.origin}/portal/case/${caseNo.replace(/[^A-Za-z0-9-]+/g, "-")}/${token}`;
