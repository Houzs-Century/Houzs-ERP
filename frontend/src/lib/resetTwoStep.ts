import { api } from "../api/client";

export function resetTwoStepConfirmText(who: string): string {
  return (
    `Reset two-step sign-in for ${who}?\n\n` +
    "Use this when they have lost the phone with the authenticator app. " +
    "Two-step sign-in is switched off and they sign in with their password only, " +
    "until they set it up again. Their password does not change."
  );
}

export function resetTwoStepDoneText(who: string): string {
  return `Two-step sign-in is off for ${who}. They can sign in with their password, then set it up again on their Profile.`;
}

export async function resetTwoStep(userId: number | string): Promise<void> {
  await api.post(`/api/users/${userId}/totp/disable`);
}
