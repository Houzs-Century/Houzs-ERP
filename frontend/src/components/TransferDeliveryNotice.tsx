import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Truck } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { canArrangeTransferDelivery } from "../auth/salesAccess";
import {
  useMarkTransferDeliveryNotNeeded,
  useTransfersAwaitingDelivery,
  type TransferAwaitingDelivery,
} from "../vendor/scm/lib/stock-queries";

/** The ids on screen, in order: the notice returns when this changes after "Later". */
export function noticeSignature(rows: ReadonlyArray<Pick<TransferAwaitingDelivery, "id">>): string {
  return rows.map((r) => r.id).join(",");
}

/**
 * Owner 2026-12-14 (option B): a posted stock transfer that Purchasing marked
 * "Needs lorry" is shown to the Logistic Admin until a Delivery Planning job is
 * tied to it. One component for both shells; the phone cannot create a job, so
 * it lists the transfers and points to the computer.
 */
export function TransferDeliveryNotice({ shell }: { shell: "desktop" | "mobile" }) {
  const navigate = useNavigate();
  const arranging = new URLSearchParams(useLocation().search).has("newTransfer");
  const { user } = useAuth();
  const allowed = !!user?.id && canArrangeTransferDelivery(user);
  const { data } = useTransfersAwaitingDelivery(allowed);
  const clear = useMarkTransferDeliveryNotNeeded();
  const [laterFor, setLaterFor] = useState<string | null>(null);

  const rows = data ?? [];
  const signature = noticeSignature(rows);
  if (!allowed || arranging || rows.length === 0 || laterFor === signature) return null;

  const arrange = (id: string) => {
    navigate(`/scm/delivery-planning?newTransfer=${encodeURIComponent(id)}`);
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Stock transfers need delivery arranged"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-lg border border-accent/40 bg-surface shadow-slab">
        <div className="flex items-center gap-2 bg-primary-soft px-4 py-3 text-accent">
          <Truck size={16} className="shrink-0" />
          <span className="text-[11px] font-bold uppercase tracking-wider">Delivery to arrange</span>
        </div>

        <div className="px-4 py-3">
          <div className="text-[13px] font-semibold text-ink">
            {rows.length} stock transfer{rows.length === 1 ? "" : "s"} need{rows.length === 1 ? "s" : ""} a lorry
          </div>
          <ul className="mt-2 max-h-[50vh] space-y-2 overflow-y-auto">
            {rows.map((t) => (
              <li key={t.id} data-testid="transfer-delivery-row" className="rounded-md border border-border-subtle px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-ink">{t.transferNo}</div>
                    <div className="text-[11.5px] text-ink-secondary">
                      {t.fromCode ?? "?"} to {t.toCode ?? "?"}
                      {t.transferDate ? ` · ${t.transferDate.replaceAll("-", "/")}` : ""}
                    </div>
                    {t.notes && <div className="truncate text-[11px] text-ink-muted">{t.notes}</div>}
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    <button
                      type="button"
                      disabled={clear.isPending}
                      onClick={() => clear.mutate(t.id)}
                      className="rounded-md border border-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink-secondary hover:border-accent/40 hover:text-accent disabled:opacity-50"
                    >
                      No lorry needed
                    </button>
                    {shell === "desktop" && (
                      <button
                        type="button"
                        onClick={() => arrange(t.id)}
                        className="rounded-md bg-accent px-3 py-1 text-[11px] font-semibold text-white hover:opacity-90"
                      >
                        Arrange
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {shell === "mobile" && (
            <div className="mt-2 text-[11px] text-ink-muted">
              Arrange the lorry on a computer: Delivery Planning, New job, Transfer item.
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border-subtle px-4 py-2.5">
          <span className="text-[10px] text-ink-muted">Shown until a Delivery Planning job is made for each transfer</span>
          <button
            type="button"
            onClick={() => setLaterFor(signature)}
            className="rounded-md border border-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink-secondary hover:border-accent/40 hover:text-accent"
          >
            Later
          </button>
        </div>
      </div>
    </div>
  );
}
