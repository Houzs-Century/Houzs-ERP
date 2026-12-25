import { DO_PRESHIP_STATES, DO_SHIPPED_STATES, CONFIRM_HOP_STATES } from "../scm/shared/do-shipped-states";

type Obj = Record<string, unknown>;
type Seen = { body: Obj; status: string };
type Effect = readonly string[] | ((seen: Seen) => readonly string[]);

const to = (body: Obj): string => String(body.status ?? "").trim().toUpperCase();
const draftSave = (body: Obj): boolean => body.asDraft === true;
const BOOKED = "Its entry in the accounts is reversed.";

const EFFECTS: Record<string, Effect> = {
  "PATCH /api/scm/mfg-sales-orders/:docNo/status": ({ body, status }) => {
    if (to(body) === "CANCELLED" && status && status !== "CANCELLED") {
      return ["The stock held for this order is let go.", ...(status === "DRAFT" ? [] : ["Money already paid on it becomes credit for the customer."])];
    }
    return status === "CANCELLED" && to(body) && to(body) !== "CANCELLED" ? ["The credit given when it was cancelled is taken back."] : [];
  },
  "POST /api/scm/mfg-sales-orders/:docNo/payments": ["The payment goes on the order and into the accounts, and an official receipt is made."],
  "PATCH /api/scm/delivery-orders-mfg/:id/status": ({ body, status }) => {
    const next = to(body);
    const leaves = (DO_SHIPPED_STATES as readonly string[]).includes(next) && (DO_PRESHIP_STATES as readonly string[]).includes(status);
    return [
      ...(leaves ? ["The goods leave stock."] : []),
      ...(leaves && (CONFIRM_HOP_STATES as readonly string[]).includes(next) ? ["The customer may be emailed that the delivery is coming (only when delivery emails are switched on and the order has an email address)."] : []),
      ...(next === "DELIVERED" && status !== "DELIVERED" ? ["The order shows it as delivered, and its invoice is made when delivery invoicing is switched on."] : []),
      ...(next === "CANCELLED" && (DO_SHIPPED_STATES as readonly string[]).includes(status) ? ["The goods come back into stock."] : []),
    ];
  },
  "POST /api/scm/delivery-orders-mfg": ({ body }) => (draftSave(body) ? [] : ["The goods leave stock at once."]),
  "PATCH /api/scm/mfg-purchase-orders/:id/cancel": ["The sales order lines it was made from are open to order again."],
  "PATCH /api/scm/grns/:id/post": ["The goods are added to stock.", "The purchase order shows them as received."],
  "POST /api/scm/grns": ({ body }) => (draftSave(body) ? [] : ["The goods are added to stock at once.", "The purchase order shows them as received."]),
  "PATCH /api/scm/grns/:id/cancel": ({ status }) => (status === "POSTED" ? ["The received goods are taken back out of stock.", "The purchase order shows them as still to come."] : []),
  "PATCH /api/scm/purchase-invoices/:id/post": ["The supplier's invoice is booked into the accounts."],
  "PATCH /api/scm/purchase-invoices/:id/cancel": ({ status }) => (status && status !== "DRAFT" && status !== "CANCELLED" ? [BOOKED] : []),
  "PATCH /api/scm/sales-invoices/:id/status": ({ body, status }) => {
    if (status === "DRAFT" && to(body) === "SENT") return ["The sale is booked into the accounts."];
    return to(body) === "CANCELLED" && status && status !== "DRAFT" && status !== "CANCELLED" ? [BOOKED, "Money already paid on it becomes credit for the customer."] : [];
  },
  "POST /api/scm/sales-invoices/:id/payments": ["The amount still owed on the invoice goes down."],
  "DELETE /api/scm/sales-invoices/:id/payments/:paymentId": ["The amount still owed on the invoice goes up again, and the payment's entry in the accounts is reversed."],
  "POST /api/scm/payment-vouchers/:id/approve": ["The payment is booked into the accounts."],
  "POST /api/scm/payment-vouchers/:id/post": ["The payment is booked into the accounts."],
  "POST /api/scm/payment-vouchers/:id/cancel": ({ status }) => (status === "POSTED" ? [BOOKED] : []),
  "POST /api/scm/stock-transfers": ["The stock moves from one warehouse to the other at once."],
  "PATCH /api/scm/stock-transfers/:id/cancel": ({ status }) => (status === "POSTED" ? ["The stock moves back."] : []),
  "PATCH /api/scm/stock-takes/:id/post": ["Stock is corrected to the counted figures. A large difference waits for a supervisor first."],
  "PATCH /api/scm/stock-takes/:id/approve": ["Stock is corrected to the counted figures."],
  "PATCH /api/scm/stock-takes/:id/reverse": ["The stock corrections from this count are undone."],
  "POST /api/scm/inventory/adjustments": ["Stock goes up or down by these quantities at once."],
  "POST /api/scm/purchase-returns": ["The goods leave stock."],
  "PATCH /api/scm/purchase-returns/:id/cancel": ["The goods come back into stock."],
  "PATCH /api/scm/delivery-returns/:id/status": ({ body, status }) => (to(body) === "CANCELLED" && status !== "CANCELLED" ? ["The returned goods are taken out of stock again."] : []),
  "POST /api/attendance/leave/:id/review": ["The person who asked is told the answer."],
  "POST /api/users/:id/reset-password": ["They are emailed a link to set a new password. Their account does not change until they use it."],
};

/** What else a person would want to know happens, read from each handler. Silent when not sure. */
export function alsoHappens(routeKey: string, body: Obj, status: unknown): string[] {
  const effect = EFFECTS[routeKey];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- most routes have no line, and the record type says otherwise
  if (!effect) return [];
  return [...(typeof effect === "function" ? effect({ body, status: typeof status === "string" ? status.trim().toUpperCase() : "" }) : effect)];
}

export const EFFECT_ROUTES: readonly string[] = Object.keys(EFFECTS);
