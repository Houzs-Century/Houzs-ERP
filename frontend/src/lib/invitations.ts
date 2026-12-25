import { api } from "../api/client";
import type { Invitation } from "../types";

/** Expiring-soon window for a pending invitation (2 days). */
export const INVITE_EXPIRING_SOON_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * Expiry bucket for an invitation — drives the status badge and row dimming
 * on BOTH surfaces (desktop Team.tsx table, mobile MobileInvitations card).
 */
export function inviteExpiry(inv: Invitation): "expired" | "expiring" | "pending" {
  const ms = new Date(inv.expires_at).getTime() - Date.now();
  if (ms < 0) return "expired";
  if (ms < INVITE_EXPIRING_SOON_MS) return "expiring";
  return "pending";
}

function copyInsideTheTap(link: Promise<string>): Promise<boolean> {
  if (typeof ClipboardItem === "undefined" || typeof navigator.clipboard.write !== "function") return Promise.resolve(false);
  const text = link.then((t) => new Blob([t], { type: "text/plain" }));
  return navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]).then(() => true, () => false);
}

/**
 * Copy Link on both surfaces. The ERP keeps no readable copy of an invitation
 * link, so each copy is a new link and the earlier one stops working. The link
 * itself is never shown on screen.
 */
export async function copyNewInviteLink(inv: Pick<Invitation, "id" | "email">): Promise<{ ok: boolean; text: string }> {
  const made = api.post<{ invite_url: string }>(`/api/users/invitations/${inv.id}/link`).then((r) => r.invite_url);
  const copying = copyInsideTheTap(made);
  let link: string;
  try {
    link = await made;
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : "Could not make a new invite link." };
  }
  try {
    if (!(await copying)) await navigator.clipboard.writeText(link);
    return { ok: true, text: `New invite link for ${inv.email} copied. Any link sent earlier no longer works.` };
  } catch {
    return { ok: false, text: "The browser did not allow the copy. Press Resend to email a new link: any link sent earlier no longer works." };
  }
}

/** Why an email did not go, in the server's words. */
export const emailProblemText = (answer: { email_problem?: string | null }): string => answer.email_problem || "The email did not go.";

/** What the server answered about the invitation email it sent while saving a member. */
export type SentInvitation = { email: string; email_sent: boolean };

/** One sentence for the admin after a save that sent a new invitation. */
export function invitationSentText(invitation: SentInvitation): string {
  return invitation.email_sent
    ? `They have not joined yet, so a new invitation was emailed to ${invitation.email}.`
    : `They have not joined yet, and the invitation email to ${invitation.email} did not go. Send it again from their profile.`;
}
