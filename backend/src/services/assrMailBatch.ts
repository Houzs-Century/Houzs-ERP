import type { Env } from "../types";
import { publicUrl, sendEmail, type EmailPurpose } from "./email";

export interface AssrMail {
  to: string;
  purpose: EmailPurpose;
  refId: number;
  subject: string;
  html: string;
  groupSubject: string;
}

/**
 * Sends the service-case mails of one run as one mail per recipient per
 * purpose (HC-0306). One case keeps its full mail; several cases become a
 * list with one line each, short enough that mail clients do not clip it.
 */
export async function sendAssrMails(env: Env, mails: AssrMail[]): Promise<void> {
  const groups = new Map<string, AssrMail[]>();
  for (const mail of mails) {
    const key = `${mail.to.toLowerCase()}|${mail.purpose}`;
    const group = groups.get(key);
    if (group) group.push(mail);
    else groups.set(key, [mail]);
  }
  for (const group of groups.values()) {
    const { to, purpose, refId, subject, html, groupSubject } = group[0];
    const single = { subject, html, refId };
    const grouped = {
      subject: `${groupSubject} (${group.length} cases)`,
      html: groupHtml(group.map((m) => m.subject), publicUrl(env, `/assr`)),
    };
    await sendEmail(env, { to, purpose, refType: "assr", ...(group.length === 1 ? single : grouped) });
  }
}

function groupHtml(lines: string[], link: string): string {
  return `
    <div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;max-width:640px;margin:0 auto;padding:24px;color:#222">
      <ul style="padding-left:18px;font-size:13px">${lines.map((l) => `<li>${l}</li>`).join("")}</ul>
      <a href="${link}">Open service cases</a>
    </div>`;
}
