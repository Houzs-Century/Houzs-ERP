import type { Env } from "../../types";
import { getBrandingForCompany, resolveCompanyCode } from "../branding";
import { isChannelEnabled, isQuotaRefusal, publicUrl, sendEmail } from "../email";

export type MailResult = { status: "sent" } | { status: "not_sent"; reason: string };

export interface ThreeplMailDeps {
  mailOn: (env: Env) => Promise<boolean>;
  companyName: (env: Env, companyId: number) => Promise<string>;
  pageUrl: (env: Env, companyId: number, path: string) => Promise<string>;
  send: (env: Env, to: string, subject: string, html: string, companyId: number) => Promise<MailResult>;
}

const live: ThreeplMailDeps = {
  mailOn: (env) => isChannelEnabled(env, "threepl_invite"),
  companyName: async (env, companyId) => (await getBrandingForCompany(env, companyId)).companyName,
  pageUrl: async (env, companyId, path) => publicUrl(env, path, await resolveCompanyCode(env, companyId)),
  send: async (env, to, subject, html, companyId) => {
    const r = await sendEmail(env, { to, subject, html, purpose: "threepl_invite", companyCode: await resolveCompanyCode(env, companyId) });
    if (r.status === "sent" || (r.retrying && !isQuotaRefusal(r.reason ?? null))) return { status: "sent" };
    return { status: "not_sent", reason: r.status === "skipped" ? "Email is switched off or not set up." : "The email provider refused the message." };
  },
};

let current: ThreeplMailDeps = live;

/** Tests only: stand in for the switch, the branding, the address and the mail provider. Returns the undo. */
export function useThreeplMailForTests(deps: ThreeplMailDeps): () => void {
  const before = current;
  current = deps;
  return () => { current = before; };
}

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The message a 3PL person gets: an invite from staff, or the link they asked for with Forgot password. */
export function threeplMailHtml(p: {
  name: string; threeplName: string; companyName: string; url: string; kind: "invite" | "reset"; hours: number;
}): { subject: string; html: string } {
  const subject = p.kind === "invite"
    ? `${p.companyName}: your delivery pages for ${p.threeplName}`
    : `${p.companyName}: choose a new password`;
  const intro = p.kind === "invite"
    ? `${esc(p.companyName)} opened the delivery pages for ${esc(p.threeplName)}. There you see the deliveries on your own lorries and set the delivery date.`
    : `You asked for a link to choose a new password for the ${esc(p.companyName)} delivery pages.`;
  const button = p.kind === "invite" ? "Choose your password" : "Choose a new password";
  const html = `
    <div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#222">
      <h2 style="margin:0 0 10px">Hi ${esc(p.name)},</h2>
      <p>${intro}</p>
      <p style="margin:24px 0">
        <a href="${esc(p.url)}" style="display:inline-block;padding:12px 22px;background:#a16a2e;color:#fff;border-radius:6px;text-decoration:none;font-weight:600">${button}</a>
      </p>
      <p style="color:#777;font-size:12px">This link works once, for ${p.hours} ${p.hours === 1 ? "hour" : "hours"}. If the button does not work, paste this link into your browser:</p>
      <p style="color:#555;font-size:11px;word-break:break-all">${esc(p.url)}</p>
      <p style="color:#777;font-size:12px">If you were not expecting this email, you can ignore it.</p>
    </div>`;
  return { subject, html };
}

/** The set-password page for a token, on the company's own ERP address. The secret rides after the #, never sent to a server. */
export async function threeplSetupUrl(env: Env, companyId: number, token: string, deps: ThreeplMailDeps = current): Promise<string> {
  return `${await deps.pageUrl(env, companyId, "/3pl/setup")}#t=${token}`;
}

/** Email a set-password link. Never throws: the answer says whether it left, and if not, why. */
export async function sendThreeplLink(
  env: Env,
  p: { to: string; name: string; threeplName: string; companyId: number; token: string; kind: "invite" | "reset"; hours: number },
  deps: ThreeplMailDeps = current,
): Promise<MailResult> {
  try {
    if (!(await deps.mailOn(env))) return { status: "not_sent", reason: "3PL emails are switched off in Settings > Email." };
    const url = await threeplSetupUrl(env, p.companyId, p.token, deps);
    const { subject, html } = threeplMailHtml({
      name: p.name, threeplName: p.threeplName, companyName: await deps.companyName(env, p.companyId), url, kind: p.kind, hours: p.hours,
    });
    return await deps.send(env, p.to, subject, html, p.companyId);
  } catch {
    return { status: "not_sent", reason: "The message could not be made." };
  }
}
