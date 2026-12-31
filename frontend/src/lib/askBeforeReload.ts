import type { useDialogOptional } from "../hooks/useDialog";
import { askingAside, shouldAskBeforeReload } from "./appBusy";
import { runBeforeManualReload } from "./beforeManualReload";
import { allowNextUnload } from "./leaveGuard";

/** Asks in the app's own words when something could be lost, then reloads. */
export async function askThenReload(dialog: ReturnType<typeof useDialogOptional>): Promise<boolean> {
  if (shouldAskBeforeReload()) {
    const leave = await askingAside(async () => dialog?.confirm({
      title: "Reload and lose your work?",
      message: "Something on this page is not saved yet, or is still being saved. Reloading now can lose it.",
      confirmLabel: "Reload anyway",
      cancelLabel: "Stay on this page",
      tone: "danger",
    }));
    if (leave !== true) return false;
    allowNextUnload();
  }
  runBeforeManualReload();
  window.location.reload();
  return true;
}
