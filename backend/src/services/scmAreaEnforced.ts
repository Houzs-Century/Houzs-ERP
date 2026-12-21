import type { AuthUser } from "./auth";

/** True for a Finance page key: `scm.finance` and every `scm.finance.*` sub-page. */
export function isScmFinanceArea(area: string): boolean {
  return area === "scm.finance" || area.startsWith("scm.finance.");
}

/**
 * Whether the role's page-access matrix decides this SCM area for this user.
 * HC-0305: a full-cohort position keeps the whole SCM matrix off, except Finance
 * once its role carries Finance rows.
 */
export function scmAreaEnforced(
  user: Pick<AuthUser, "scm_l2_configured" | "scm_finance_configured">,
  area: string,
): boolean {
  if (user.scm_l2_configured) return true;
  return user.scm_finance_configured && isScmFinanceArea(area);
}
