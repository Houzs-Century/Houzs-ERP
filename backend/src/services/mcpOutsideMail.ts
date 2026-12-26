import { mayReceive } from "./mcp-actions";

const MAIL_KINDS: ReadonlySet<string> = new Set(["email", "mail_reply"]);
export const isMailKind = (kind: string): boolean => MAIL_KINDS.has(kind);

/** An email or reply with anyone outside our own companies waits for the person's Approve click in the ERP. */
export function outsideRecipients(kind: string, body: unknown): string[] {
  if (!MAIL_KINDS.has(kind)) return [];
  const b = (body && typeof body === "object" ? body : {}) as { to?: unknown; cc?: unknown; bcc?: unknown };
  return [b.to, b.cc, b.bcc]
    .flatMap((v) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []))
    .map((v) => String(v).trim())
    .filter((a) => a !== "" && !mayReceive(a, null));
}

export const OUTSIDE_NOT_YET = "Nothing is sent yet. It goes outside the company: say yes here to put it on your approval list in the ERP, then press Approve there to send it.";

export function filedMail(approvalsUrl: string, summary: string): { text: string; status: number; note: string } {
  return {
    text: JSON.stringify({
      done: false,
      sent: false,
      approvalList: approvalsUrl,
      next: "This goes outside the company, so it is NOT sent and cannot be sent from this chat. It is on the person's approval list in the ERP: tell them to open approvalList, read it and press Approve there (or Reject). It stays on that list for 24 hours. Do not call confirm_action for it again.",
      summary,
    }),
    status: 202,
    note: "on the ERP approval list",
  };
}
