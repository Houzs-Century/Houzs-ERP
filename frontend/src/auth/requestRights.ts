import type { AccessLevel, AuthUser } from "../types";
import { hasAnyScmPageAccess, isSalesStaff } from "./salesAccess";
import { scmAreaEnforced } from "./scmAreaEnforced";

export function mayReadScmArea(
  user: AuthUser | null | undefined,
  can: (perm: string) => boolean,
  pageAccess: (page: string) => AccessLevel,
  area: string,
): boolean {
  const inScm =
    can("scm.access") || hasAnyScmPageAccess(user) || (area === "scm.sales.orders" && isSalesStaff(user));
  if (!inScm) return false;
  return !scmAreaEnforced(user, area) || pageAccess(area) !== "none";
}
