import type { AuthUser } from "../types";

/** True for a Finance page key: `scm.finance` and every `scm.finance.*` sub-page. */
export function isScmFinanceArea(area: string): boolean {
  return area === "scm.finance" || area.startsWith("scm.finance.");
}

/**
 * Mirrors backend `services/scmAreaEnforced.ts`: whether the role's page-access
 * matrix, not the `scm.access` umbrella, decides this SCM area (HC-0305).
 */
export function scmAreaEnforced(
  user: Pick<AuthUser, "scm_l2_configured" | "scm_finance_configured"> | null | undefined,
  area: string,
): boolean {
  if (user?.scm_l2_configured) return true;
  return !!user?.scm_finance_configured && isScmFinanceArea(area);
}
