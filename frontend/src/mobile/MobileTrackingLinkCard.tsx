import { useState } from "react";
import { Link2 } from "lucide-react";
import { useNotify } from "../vendor/scm/components/NotifyDialog";
import { canShareTracking, copyDeliveryTrackingLink } from "../vendor/scm/lib/delivery-tracking-link";

/** Phone twin of the desktop "Copy tracking link" button on a delivery order (owner 2026-12-11). */
export function MobileTrackingLinkCard({ doId, status }: { doId: string; status: string | null }) {
  const notify = useNotify();
  const [busy, setBusy] = useState(false);
  if (!canShareTracking(status)) return null;
  const copy = () => {
    setBusy(true);
    copyDeliveryTrackingLink(doId)
      .then(
        (url) => notify({ title: "Tracking link copied", body: `Send it to the customer. It shows the lorry on a map while the driver is on the way.\n${url}` }),
        (e) => notify({ title: "Could not copy the tracking link", body: e instanceof Error ? e.message : "Please try again.", tone: "error" }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="mx-3 my-3">
      <button
        type="button"
        onClick={copy}
        disabled={busy}
        className="flex w-full items-center justify-center gap-2 rounded-xl border border-border bg-surface px-4 py-3 text-[14px] font-medium text-ink active:bg-surface-dim disabled:opacity-60"
      >
        <Link2 size={16} aria-hidden />
        {busy ? "Copying…" : "Copy tracking link for customer"}
      </button>
    </div>
  );
}
