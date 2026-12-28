import { PackageCheck } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { canAcknowledgeTransfers } from "../auth/salesAccess";
import {
  isAwaitingAcknowledgement,
  useAcknowledgeStockTransfer,
  type StockTransferRow,
} from "../vendor/scm/lib/stock-queries";
import { Badge } from "./Badge";
import { Button } from "./Button";

/** Receipt of a waiting transfer: the Acknowledge button for a holder of the capability, the plain state for everyone else. */
export function AcknowledgeTransferButton({ transfer }: { transfer: StockTransferRow }) {
  const { user } = useAuth();
  const acknowledge = useAcknowledgeStockTransfer();
  if (!isAwaitingAcknowledgement(transfer)) return null;
  if (!canAcknowledgeTransfers(user)) return <Badge tone="warning" size="xs">To acknowledge</Badge>;
  const label = acknowledge.isPending ? "Acknowledging…" : acknowledge.isSuccess ? "Acknowledged" : "Acknowledge";
  return (
    <Button
      type="button"
      variant="primary"
      className="!h-7 whitespace-nowrap !px-2.5 !text-[11.5px]"
      icon={<PackageCheck size={13} strokeWidth={1.75} />}
      aria-label={`${label} ${transfer.transfer_no}`}
      title="Confirm the goods arrived at the receiving warehouse"
      disabled={acknowledge.isPending || acknowledge.isSuccess}
      onClick={(e) => {
        e.stopPropagation();
        const secondClickOfDouble = e.detail > 1;
        if (!secondClickOfDouble) acknowledge.mutate(transfer.id);
      }}
    >
      {label}
    </Button>
  );
}
