import type { useDialogOptional } from "../hooks/useDialog";
import { runBeforeManualReload } from "./beforeManualReload";
import { allowNextUnload } from "./leaveGuard";

/** A reload the person asked for. False when they chose to stay. */
export async function askThenReload(dialog: ReturnType<typeof useDialogOptional>): Promise<boolean> {
  const ask = await import("./appBusy").then((busy) => busy.shouldAskBeforeReload(), () => true);
  if (ask) {
    const leave = await dialog?.confirm({
      title: "Reload and lose your work?",
      message: "Something on this page is not saved yet, or is still being saved. Reloading now can lose it.",
      confirmLabel: "Reload anyway",
      cancelLabel: "Stay on this page",
      tone: "danger",
    });
    if (leave !== true) return false;
    allowNextUnload();
  }
  runBeforeManualReload();
  window.location.reload();
  return true;
}
