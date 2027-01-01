import { NAV_TABS, type NavTab } from "../components/Sidebar";
import { makeNavVisible, type NavFilterCtx } from "../components/navFilter";
import type { AuthUser } from "../types";
import { mobileDestinationMatches } from "./mobileRoute";

export type PhoneTab = "orders" | "service" | "calendar" | "profile";

/** Which phone destinations this person may open, by the same gates as the computer menu. */
export function phoneAllows(ctx: NavFilterCtx): (to: string) => boolean {
  const navVisible = makeNavVisible(ctx);
  const flatNav: NavTab[] = [];
  const walkNav = (t: NavTab) => { flatNav.push(t); (t.children ?? []).forEach(walkNav); };
  NAV_TABS.forEach(walkNav);
  return (to) => flatNav.some((t) => t.to != null && mobileDestinationMatches(to, t.to) && navVisible(t));
}

/** The bottom tabs this person has, and the one the phone app opens on. */
export function phoneTabs(ctx: NavFilterCtx, allowed: (to: string) => boolean = phoneAllows(ctx)) {
  const canOrders = allowed("/scm/sales-orders");
  const canService = allowed("/assr");
  const canCalendar = ctx.pageAccess("projects.calendar") !== "none";
  const firstTab: PhoneTab = canOrders ? "orders" : canService ? "service" : canCalendar ? "calendar" : "profile";
  return { canOrders, canService, canCalendar, firstTab };
}

/** The tab the phone app opens on for a person who has just been named, before the app is drawn; null when it opens on none. */
export function opensOn(user: AuthUser): PhoneTab | null {
  if (user.password_change_required) return null;
  const isAdmin = user.permissions.includes("*");
  return phoneTabs({
    user,
    can: (perm) => isAdmin || user.permissions.includes(perm),
    pageAccess: (page) => (isAdmin ? "full" : user.page_access?.[page] ?? "none"),
  }).firstTab;
}

export const opensOnCalendar = (user: AuthUser): boolean => opensOn(user) === "calendar";
