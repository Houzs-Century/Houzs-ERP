import type { Env } from "../types";
import { escapeHtml, sendEmail } from "./email";

/** Tell both the old and the new address that the sign-in email of an account was changed. */
export async function announceSignInEmailChange(env: Env, userId: number, from: string, to: string): Promise<void> {
  const text = `The sign-in email for this account was changed from ${from} to ${to}. Sign in with ${to} from now on. If you did not expect this, tell your administrator.`;
  for (const address of [from, to]) {
    try {
      await sendEmail(env, {
        to: address,
        subject: "Your sign-in email was changed",
        html: `<p>${escapeHtml(text)}</p>`,
        text,
        purpose: "password_reset",
        refType: "user",
        refId: userId,
      });
    } catch (e) {
      console.warn("[sign-in email notice] not sent", e);
    }
  }
}
