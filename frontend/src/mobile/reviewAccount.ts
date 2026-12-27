/** The role of the app-store review account. */
export const REVIEW_ROLE = "Store Review";

const REVIEW_PAGES = new Set(["/scm/delivery-planning-driver", "/hr/punch", "/scm/sales-orders", "/assr"]);

/** The review account can open only these pages (the server's list is
 *  services/storeReviewGate.ts), so its menu shows no others. */
export function openToRole(roleName: string | null | undefined, to: string): boolean {
  return roleName !== REVIEW_ROLE || REVIEW_PAGES.has(to.split("?")[0]);
}
