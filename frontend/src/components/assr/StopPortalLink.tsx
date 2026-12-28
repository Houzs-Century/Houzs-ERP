import { useState } from "react";
import { useAuth } from "../../auth/AuthContext";
import { useDialog } from "../../hooks/useDialog";
import { useToast } from "../../hooks/useToast";
import { STOP_LINK, stopPortalLinks, type PortalLinkKind } from "../../lib/assrPortalLinks";

export function StopPortalLink({ caseId, kind, onStopped }: { caseId: number; kind: PortalLinkKind; onStopped: () => void }) {
  const { can } = useAuth();
  const dialog = useDialog();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!can("service_cases.write")) return null;

  async function stop() {
    const words = STOP_LINK[kind];
    if (!(await dialog.confirm(`${words.title}\n\n${words.body}`))) return;
    setBusy(true);
    try {
      await stopPortalLinks(caseId, kind);
      toast.success(words.done);
      onStopped();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The link could not be stopped. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" onClick={() => void stop()} disabled={busy} className="mt-1.5 block text-[11px] font-semibold text-err hover:underline disabled:opacity-50">
      {busy ? "Stopping…" : "Stop this link"}
    </button>
  );
}
