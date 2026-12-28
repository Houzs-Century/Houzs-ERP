import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth/AuthContext";
import { canAcknowledgeTransfers } from "../auth/salesAccess";
import { StockTransferLinesExpansion } from "../components/StockTransferLinesExpansion";
import { useConfirm } from "../vendor/scm/components/ConfirmDialog";
import {
  isAwaitingAcknowledgement,
  useAcknowledgeStockTransfer,
  type StockTransferRow,
} from "../vendor/scm/lib/stock-queries";
import { invalidateMobileLists } from "./sharedInvalidate";

/** The phone's question before a receipt is recorded; the list card and the transfer screen ask the same one. */
export const TRANSFER_ACK_CONFIRM = {
  title: "Acknowledge this transfer?",
  body: "This records that the goods arrived at the receiving warehouse.",
  confirmLabel: "Acknowledge",
};

const BTN: React.CSSProperties = { width: "auto", flex: 1, height: 40, padding: "0 12px", fontSize: 13 };

/** Items and Acknowledge on a stock transfer's list card, so neither needs the transfer opened. */
export function MobileTransferCardFooter({ transfer }: { transfer: StockTransferRow }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const acknowledge = useAcknowledgeStockTransfer();
  const [open, setOpen] = useState(false);
  const canAcknowledge = isAwaitingAcknowledgement(transfer) && canAcknowledgeTransfers(user);
  const settled = acknowledge.isPending || acknowledge.isSuccess;

  const onAcknowledge = async () => {
    if (!(await confirm({ ...TRANSFER_ACK_CONFIRM, body: `${transfer.transfer_no}. ${TRANSFER_ACK_CONFIRM.body}` }))) return;
    await acknowledge.mutateAsync(transfer.id).then(
      () => {
        invalidateMobileLists(qc);
        void qc.invalidateQueries({ queryKey: ["mobile-module-detail", "/stock-transfers", transfer.id] });
      },
      () => undefined,
    );
  };

  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ display: "flex", gap: 9 }}>
        <button type="button" className="btn-ghost" style={BTN} aria-expanded={open} aria-label={`${open ? "Hide items" : "Show items"} ${transfer.transfer_no}`} onClick={() => setOpen((v) => !v)}>
          {open ? "Hide items" : "Show items"}
        </button>
        {canAcknowledge && (
          <button type="button" className="btn" style={{ ...BTN, opacity: settled ? 0.55 : 1 }} disabled={settled} aria-label={`Acknowledge ${transfer.transfer_no}`} onClick={() => void onAcknowledge()}>
            {acknowledge.isPending ? "Acknowledging…" : acknowledge.isSuccess ? "Acknowledged" : "Acknowledge"}
          </button>
        )}
      </div>
      {open && <div style={{ marginTop: 8 }}><StockTransferLinesExpansion id={transfer.id} layout="compact" /></div>}
    </div>
  );
}
