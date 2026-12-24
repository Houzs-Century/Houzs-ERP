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

/** Safari copies only inside the tap itself, so the copy starts at once and the link fills it in when it arrives. */
function startCopy(link: Promise<string>): Promise<void> | null {
  if (typeof ClipboardItem === "undefined" || typeof navigator.clipboard.write !== "function") return null;
  try {
    return navigator.clipboard.write([new ClipboardItem({ "text/plain": link.then((t) => new Blob([t], { type: "text/plain" })) })]);
  } catch {
    return null;
  }
}

/**
 * Copy Link on both surfaces. The ERP keeps no readable copy of an invitation
 * link, so each copy is a new link and the earlier one stops working. The link
 * itself is never shown on screen.
 */
export async function copyNewInviteLink(inv: Pick<Invitation, "id" | "email">): Promise<{ ok: boolean; text: string }> {
  const made = api.post<{ invite_url: string }>(`/api/users/invitations/${inv.id}/link`).then((r) => r.invite_url);
  const copying = startCopy(made);
  copying?.catch(() => undefined);
  let link: string;
  try {
    link = await made;
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : "Could not make a new invite link." };
  }
  try {
    await (copying ? copying.catch(() => navigator.clipboard.writeText(link)) : navigator.clipboard.writeText(link));
    return { ok: true, text: `New invite link for ${inv.email} copied. Any link sent earlier no longer works.` };
  } catch {
    return { ok: false, text: "The browser did not allow the copy. Press Resend to email a new link: any link sent earlier no longer works." };
  }
}
