import { useCancelRequest } from "../vendor/scm/lib/document-cancel-queries";
import { useConsignmentSource } from "../vendor/scm/lib/consignment-sold-queries";
import { usePickableStaff } from "../vendor/scm/lib/admin-queries";
import { useSoBackdateRequests } from "../vendor/scm/lib/payment-backdate-queries";
import { useSoDeliveryIssues } from "../vendor/scm/lib/delivery-issue-queries";
import { useSoLiveLorries } from "../vendor/scm/lib/so-live-lorries";
import { useSoLoaners } from "../vendor/scm/lib/loaner-queries";
import { useOrderMoney } from "../vendor/scm/lib/so-money-queries";

function ShareListRead() {
  usePickableStaff();
  return null;
}

/**
 * Asks for what the cards of a phone sales order show while the order itself is
 * still on its way. The cards only need the order number, but they are drawn
 * after the order arrives, so each used to start its own request a full round
 * later. They find the answer here under the same key and ask nothing again.
 */
export function SoSideReads({ docNo, canShare }: { docNo: string; canShare: boolean }) {
  useSoLiveLorries(docNo, false);
  useSoDeliveryIssues(docNo);
  useConsignmentSource("so", docNo);
  useSoLoaners(docNo);
  useCancelRequest("so", docNo);
  useOrderMoney(docNo);
  useSoBackdateRequests(docNo);
  return canShare ? <ShareListRead /> : null;
}
