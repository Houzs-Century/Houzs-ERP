import type { AccessLevel } from "./pageAccess";

/** The role `setup-store-review-demo.mjs` gives the app-store review account. */
export const STORE_REVIEW_ROLE = "Store Review";

/**
 * The demo screens the review account may look at (Sales Orders, Service Cases)
 * sit behind job rights that the role must not hold in the database. They are
 * added to the signed-in user only. What the account can actually call is still
 * the short list in storeReviewGate.ts, and only for the demo company.
 */
export function addStoreReviewReads(
  roleName: string | null | undefined,
  permissions: string[],
  permissionsSet: Set<string>,
  pageAccess: Record<string, AccessLevel>,
): void {
  if (roleName !== STORE_REVIEW_ROLE) return;
  permissions.push("service_cases.read");
  permissionsSet.add("service_cases.read");
  pageAccess["scm.sales.orders"] = "view";
}
