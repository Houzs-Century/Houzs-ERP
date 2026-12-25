import { api } from "../api/client";

export const SIGN_OUT_EVERYWHERE_TEXT =
  "Sign out of all devices?\n\nEvery phone, computer and tablet signed in to your account is signed out, including this one.";

export async function signOutEverywhere(): Promise<void> {
  await api.post("/api/auth/logout-all");
}
