/** The role of the app-store review account. */
export const REVIEW_ROLE = "Store Review";

const REVIEW_PAGES = new Set(["/scm/delivery-planning-driver", "/hr/punch", "/scm/sales-orders", "/assr"]);

/** The review account can open only these pages (the server's list is
 *  services/storeReviewGate.ts), so its menu shows no others. */
export function openToRole(roleName: string | null | undefined, to: string): boolean {
  return roleName !== REVIEW_ROLE || REVIEW_PAGES.has(to);
}

/** The finished menu, after the computer's pages and the overviews were added. */
export function menuOpenToRole<G extends { items: readonly { to: string }[] }>(
  roleName: string | null | undefined,
  groups: readonly G[],
): G[] {
  return groups
    .map((g) => ({ ...g, items: g.items.filter((it) => openToRole(roleName, it.to)) }))
    .filter((g) => g.items.length > 0);
}
