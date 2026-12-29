import { DO_PRESHIP_STATES, DO_SHIPPED_STATES, CONFIRM_HOP_STATES } from "../scm/shared/do-shipped-states";

type Obj = Record<string, unknown>;
type Seen = { body: Obj; status: string };
type Effect = readonly string[] | ((seen: Seen) => readonly string[]);

const word = (v: unknown): string => (typeof v === "string" ? v.trim().toUpperCase() : "");
const to = (body: Obj): string => word(body.status);
const unlessDraft = (lines: readonly string[]): Effect => ({ body }) => (body.asDraft === true ? [] : lines);
const whenBooked = (lines: readonly string[]): Effect => ({ status }) => (status && status !== "DRAFT" && status !== "CANCELLED" ? lines : []);

const UNBOOKED = "Any entry it has in the accounts is reversed.";
const BACK_IN_STOCK = "Any goods this delivery took out of stock come back.";
const BECOMES_CREDIT = "Money already paid on it becomes credit for the customer.";
const CREDIT_TAKEN_BACK = "The credit given when it was cancelled is taken back.";
const MAY_BE_EMAILED = "The customer may be emailed that the delivery is coming (only when delivery emails are switched on and the order has an email address).";
const SHIPPED_AT_ONCE = ["The goods leave stock at once.", MAY_BE_EMAILED];
const RECEIVED_AT_ONCE = ["The goods are added to stock at once.", "The purchase order shows them as received."];
const SALE_BOOKED = ["The sale is booked into the accounts.", "If the customer has credit with us, it is used on what is still owed."];
const SUPPLIER_BILL_BOOKED = ["The supplier's invoice is booked into the accounts."];
const PAID_OUT = ["The payment is booked into the accounts."];
const LEFT_FOR_SUPPLIER = ["The goods leave stock at once."];
const CUSTOMER_RETURN = ["The returned goods go back into stock at once.", "The order shows them as still to be delivered."];
const CONSIGNED_IN = ["The goods are added to stock at once."];
const PUT_BACK = "The stock this return moved is put back where it was.";

const EFFECTS: Record<string, Effect> = {
  "PATCH /api/scm/mfg-sales-orders/:docNo/status": ({ body, status }) => {
    if (to(body) === "CANCELLED" && status && status !== "CANCELLED") return ["The stock held for this order is let go.", ...(status === "DRAFT" ? [] : [BECOMES_CREDIT])];
    return status === "CANCELLED" && to(body) && to(body) !== "CANCELLED" ? [CREDIT_TAKEN_BACK] : [];
  },
  "POST /api/scm/mfg-sales-orders/:docNo/cancel-request": ["The order is not cancelled yet. It stays as it is until the cancellation is approved."],
  "POST /api/scm/mfg-sales-orders/:docNo/cancel-request/approve": ["This records your approval only. The order itself is not cancelled by it: after the last approval, press Cancel now on the order, or ask the AI to cancel it."],
  "POST /api/scm/mfg-sales-orders/:docNo/payments": ["The payment goes on the order and into the accounts, and an official receipt is made."],
  "PATCH /api/scm/mfg-sales-orders/:docNo/payments/:id": ["If the amount, date or method changes, its entry in the accounts and its receipt are corrected too."],
  "DELETE /api/scm/mfg-sales-orders/:docNo/payments/:id": ["The order owes this amount again.", "The payment's entry in the accounts is reversed and its receipt is cancelled."],
  "POST /api/scm/mfg-sales-orders/:docNo/money/refund": ["This asks Finance for the refund. No money goes out until they approve and pay it."],
  "POST /api/scm/payment-requests/:id/approve-refund": ["This approves the refund. The money goes out only when Finance pays it."],
  "PATCH /api/scm/delivery-orders-mfg/:id/status": ({ body, status }) => {
    const next = to(body);
    const leaves = (DO_SHIPPED_STATES as readonly string[]).includes(next) && (DO_PRESHIP_STATES as readonly string[]).includes(status);
    return [
      ...(leaves ? ["The goods leave stock."] : []),
      ...(leaves && (CONFIRM_HOP_STATES as readonly string[]).includes(next) ? [MAY_BE_EMAILED] : []),
      ...(next === "DELIVERED" && status !== "DELIVERED" ? ["The order shows it as delivered, and its invoice is made when delivery invoicing is switched on.", "The customer does not get the automatic thank-you WhatsApp when this is done through the AI."] : []),
      ...(next === "CANCELLED" && (DO_SHIPPED_STATES as readonly string[]).includes(status) ? [BACK_IN_STOCK] : []),
    ];
  },
  "POST /api/scm/delivery-orders-mfg": unlessDraft(SHIPPED_AT_ONCE),
  "POST /api/scm/delivery-orders-mfg/from-sos": unlessDraft(SHIPPED_AT_ONCE),
  "POST /api/scm/delivery-orders-mfg/:id/revert": ({ body }) => {
    if (word(body.toStatus) === "DRAFT") return [BACK_IN_STOCK];
    return word(body.toStatus) === "DISPATCHED" ? ["The order no longer shows it as delivered. The signature and photos are kept as an earlier attempt."] : [];
  },
  "PATCH /api/scm/mfg-purchase-orders/:id/cancel": ["If it was made from sales orders, their items can be ordered again."],
  "PATCH /api/scm/grns/:id/post": ["The goods are added to stock.", "The purchase order shows them as received."],
  "POST /api/scm/grns": unlessDraft(RECEIVED_AT_ONCE),
  "POST /api/scm/grns/from-pos": RECEIVED_AT_ONCE,
  "POST /api/scm/grns/from-po-items": RECEIVED_AT_ONCE,
  "PATCH /api/scm/grns/:id/cancel": ({ status }) => (status === "POSTED" ? ["Any goods this receipt added to stock are taken out again.", "The purchase order shows them as still to come."] : []),
  "POST /api/scm/purchase-invoices": ["It is not in the accounts yet. Post it after this, or ask the AI to post it."],
  "POST /api/scm/purchase-invoices/from-grn": SUPPLIER_BILL_BOOKED,
  "POST /api/scm/purchase-invoices/from-grn-items": SUPPLIER_BILL_BOOKED,
  "PATCH /api/scm/purchase-invoices/:id/post": SUPPLIER_BILL_BOOKED,
  "PATCH /api/scm/purchase-invoices/:id/cancel": whenBooked([UNBOOKED]),
  "POST /api/scm/sales-invoices": unlessDraft(SALE_BOOKED),
  "POST /api/scm/sales-invoices/from-dos": unlessDraft(SALE_BOOKED),
  "PATCH /api/scm/sales-invoices/:id/status": ({ body, status }) => {
    if (to(body) === "SENT" && status === "DRAFT") return SALE_BOOKED;
    if (to(body) === "CANCELLED") return status && status !== "DRAFT" && status !== "CANCELLED" ? [UNBOOKED, BECOMES_CREDIT] : [];
    return status === "CANCELLED" && to(body) ? ["The sale is booked into the accounts again.", CREDIT_TAKEN_BACK] : [];
  },
  "POST /api/scm/sales-invoices/:id/payments": ["The amount still owed on the invoice goes down, and the payment goes into the accounts."],
  "DELETE /api/scm/sales-invoices/:id/payments/:paymentId": ["The amount still owed on the invoice goes up again, and the payment's entry in the accounts is reversed."],
  "POST /api/scm/payment-vouchers/:id/approve": PAID_OUT,
  "POST /api/scm/payment-vouchers/:id/post": PAID_OUT,
  "POST /api/scm/payment-vouchers/:id/cancel": ({ status }) => (status === "POSTED" ? [UNBOOKED] : []),
  "POST /api/scm/ap-invoices/:id/post": ["The bill is booked into the accounts."],
  "POST /api/scm/ap-invoices/:id/cancel": whenBooked([UNBOOKED]),
  "PATCH /api/scm/credit-notes/:id": whenBooked(["Its entry in the accounts is reversed and booked again as saved."]),
  "POST /api/scm/credit-notes/:id/post": ["The note is booked into the accounts, and what is owed on the invoices ticked on it goes down."],
  "POST /api/scm/credit-notes/:id/cancel": whenBooked([UNBOOKED, "The invoices it was used on owe that money again."]),
  "POST /api/scm/receipts/:id/void": [UNBOOKED],
  "POST /api/scm/other-debtors/receipts/:receiptId/approve": ["The money is booked into the accounts, and what is owed on the bills ticked goes down."],
  "POST /api/scm/other-debtors/receipts/:receiptId/void": [UNBOOKED, "The bills it paid owe that money again."],
  "POST /api/scm/other-debtors/bills/:billId/cancel": [UNBOOKED],
  "POST /api/scm/accounting/journal-entries": ["It is saved as a draft. It counts in the accounts only when it is posted."],
  "POST /api/scm/accounting/journal-entries/:id/post": ["It counts in the accounts from now on."],
  "POST /api/scm/accounting/journal-entries/:id/reverse": ["A second entry is made that cancels this one out. Both stay on file."],
  "POST /api/scm/stock-transfers": ["The stock moves from one warehouse to the other at once."],
  "POST /api/scm/mrp/transfer-suggestions/approve": ["A stock transfer is made for what you approve, and the stock moves at once."],
  "PATCH /api/scm/stock-transfers/:id/cancel": ({ status }) => (status === "POSTED" ? ["The stock moves back."] : []),
  "PATCH /api/scm/stock-transfers/:id/reopen": ["The stock moves to the other warehouse again."],
  "PATCH /api/scm/stock-takes/:id/post": ["Stock is corrected to the counted figures. If you are not a supervisor, a large difference waits for one to approve it first."],
  "PATCH /api/scm/stock-takes/:id/approve": ["Stock is corrected to the counted figures."],
  "PATCH /api/scm/stock-takes/:id/reverse": ["The stock corrections from this count are undone."],
  "POST /api/scm/inventory/adjustments": ["Stock goes up or down by these quantities at once."],
  "POST /api/scm/inventory/adjustments/:id/cancel": ["The stock change it made is undone."],
  "POST /api/scm/inventory/adjustments/:id/reopen": ["The stock change is made again."],
  "POST /api/scm/purchase-returns": ({ body }) => (word(body.kind) === "REPAIR" ? ["The goods move into the repair warehouse at once, until they come back."] : LEFT_FOR_SUPPLIER),
  "POST /api/scm/purchase-returns/from-grn": LEFT_FOR_SUPPLIER,
  "POST /api/scm/purchase-returns/from-grns": LEFT_FOR_SUPPLIER,
  "PATCH /api/scm/purchase-returns/:id/cancel": [PUT_BACK],
  "POST /api/scm/delivery-returns": CUSTOMER_RETURN,
  "POST /api/scm/delivery-returns/from-do": CUSTOMER_RETURN,
  "POST /api/scm/delivery-returns/from-dos": CUSTOMER_RETURN,
  "PATCH /api/scm/delivery-returns/:id/status": ({ body, status }) => (to(body) === "CANCELLED" && status !== "CANCELLED" ? ["The returned goods are taken out of stock again."] : []),
  "POST /api/scm/consignment-notes": ["The goods leave the warehouse at once."],
  "PATCH /api/scm/consignment-notes/:id/status": ({ body, status }) => (to(body) === "CANCELLED" && status !== "CANCELLED" ? ["The goods come back into the warehouse."] : []),
  "POST /api/scm/consignment-returns": ["The goods come back into the warehouse at once."],
  "PATCH /api/scm/consignment-returns/:id/status": ({ body, status }) => (to(body) === "CANCELLED" && status !== "CANCELLED" ? ["The returned goods are taken out of the warehouse again."] : []),
  "POST /api/scm/purchase-consignment-receives": CONSIGNED_IN,
  "POST /api/scm/purchase-consignment-receives/from-pcos": CONSIGNED_IN,
  "PATCH /api/scm/purchase-consignment-receives/:id/cancel": ["Any goods this receipt added to stock are taken out again."],
  "POST /api/scm/purchase-consignment-returns": LEFT_FOR_SUPPLIER,
  "POST /api/scm/purchase-consignment-returns/from-pc-receive": LEFT_FOR_SUPPLIER,
  "POST /api/scm/purchase-consignment-returns/from-pc-receives": LEFT_FOR_SUPPLIER,
  "PATCH /api/scm/purchase-consignment-returns/:id/cancel": [PUT_BACK],
  "POST /api/attendance/leave/:id/review": ["The person who asked is told the answer."],
};

/** What else a person would want to know happens, read from each handler. Silent when not sure. */
export function alsoHappens(routeKey: string, body: Obj, status: unknown): string[] {
  const effect = EFFECTS[routeKey];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- most routes have no line, and the record type says otherwise
  if (!effect) return [];
  return [...(typeof effect === "function" ? effect({ body, status: word(status) }) : effect)];
}

export const EFFECT_ROUTES: readonly string[] = Object.keys(EFFECTS);
