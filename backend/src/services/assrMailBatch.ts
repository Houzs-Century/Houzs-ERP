import type { Env } from "../types";
import { sendEmail, type EmailPurpose } from "./email";

export interface AssrMail {
  to: string;
  purpose: EmailPurpose;
  refId: number;
  subject: string;
  html: string;
  label: string;
}

/**
 * Sends the service-case mails of one run as one mail per recipient per
 * purpose (HC-0306): a person with several cases gets them listed together,
 * so the send count follows people, not cases.
 */
export async function sendAssrMails(env: Env, mails: AssrMail[]): Promise<void> {
  const groups = new Map<string, AssrMail[]>();
  for (const mail of mails) {
    const key = `${mail.to.toLowerCase()}|${mail.purpose}`;
    groups.set(key, [...(groups.get(key) ?? []), mail]);
  }
  for (const [first, ...rest] of groups.values()) {
    if (!first) continue;
    const many = rest.length > 0;
    await sendEmail(env, {
      to: first.to,
      subject: many ? `[ASSR] ${rest.length + 1} cases — ${first.label}` : first.subject,
      html: [first, ...rest].map((m) => m.html).join("<hr>"),
      purpose: first.purpose,
      refType: "assr",
      refId: many ? undefined : first.refId,
    });
  }
}
