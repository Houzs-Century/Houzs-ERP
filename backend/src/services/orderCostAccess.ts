import { hasPermission } from "./permissions";

/** Finance's key: opens Order costs, types costs, and alone marks a line No cost needed. */
export const ORDER_COSTS_FINANCE_PERM = "scm.payment_voucher.post";
/** The roles ticked to fill order costs from Procurement (owner 2026-12-18: purchasing, and salespeople for now). */
export const ORDER_COSTS_FILL_PERM = "scm.order_costs.fill";

/** May open Order costs and type a line's cost. */
export function canOpenOrderCosts(granted: ReadonlyArray<string> | ReadonlySet<string>): boolean {
  return hasPermission(granted, ORDER_COSTS_FINANCE_PERM) || hasPermission(granted, ORDER_COSTS_FILL_PERM);
}

/** May mark a line No cost needed or take the mark back. */
export function canMarkOrderCosts(granted: ReadonlyArray<string> | ReadonlySet<string>): boolean {
  return hasPermission(granted, ORDER_COSTS_FINANCE_PERM);
}
