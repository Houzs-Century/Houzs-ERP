import { useState } from "react";
import { Button } from "../components/Button";
import { useAuth } from "../auth/AuthContext";
import { useDialog } from "../hooks/useDialog";
import { useToast } from "../hooks/useToast";
import { signOutEverywhere, SIGN_OUT_EVERYWHERE_TEXT } from "../lib/signOutEverywhere";

export function SignOutEverywhereButton() {
  const { logout } = useAuth();
  const dialog = useDialog();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function run() {
    if (!(await dialog.confirm(SIGN_OUT_EVERYWHERE_TEXT))) return;
    setBusy(true);
    try {
      await signOutEverywhere();
      await logout();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not sign out of all devices. Try again.");
      setBusy(false);
    }
  }

  return (
    <Button variant="secondary" disabled={busy} onClick={() => void run()}>
      {busy ? "Signing out…" : "Sign out of all devices"}
    </Button>
  );
}
