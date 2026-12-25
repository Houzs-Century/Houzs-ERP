import type { NavTab } from "../components/Sidebar";
import { labelForPath } from "../lib/routeLabels";
import { mobileDestinationMatches, phoneScreenShows, type MobileDestination } from "./mobileRoute";

export type StaffPageGroup = { group: string; items: MobileDestination[] };

const PHONE_GROUP: Record<string, string> = {
  service: "After-sales",
  projects: "Projects · PMS",
  scm: "Sales & Finance",
  "scm-sales": "Sales & Finance",
  "scm-consignment": "Consignment",
  "scm-procurement": "Procurement & MRP",
  "scm-transportation": "Logistics",
  "scm-transportation-maintenance": "Logistics",
  "scm-warehouse": "Warehouse",
  "scm-finance": "Finance",
  "scm-finance-in": "Money in",
  "scm-finance-out": "Money out",
  "scm-finance-bank": "Bank & cards",
  "scm-finance-books": "Books",
  "scm-finance-reports": "Finance reports",
  "scm-finance-setup": "Finance setup",
  "scm-hr": "HR",
  team: "Team",
};

const LAST_GROUP = "System";
const NOT_ON_PHONE = new Set(["/", "/assistant"]);

/**
 * The computer pages in `tree` (already filtered to what this person may open)
 * that have no phone screen of their own, in the computer menu's order. The
 * phone's menu shows them next to its own rows, so a page added to the computer
 * menu is on the phone the same day.
 */
export function staffPageGroups(tree: readonly NavTab[], phoneRows: readonly MobileDestination[]): StaffPageGroup[] {
  const groups = new Map<string, MobileDestination[]>();
  const seen = new Set<string>();
  const hasPhoneScreen = (to: string) =>
    phoneScreenShows(to) && phoneRows.some((row) => mobileDestinationMatches(to, row.to));
  const walk = (tab: NavTab, groupId: string | undefined) => {
    const here = tab.groupId ?? groupId;
    if (tab.children) {
      tab.children.forEach((child) => walk(child, here));
      return;
    }
    if (!tab.to || NOT_ON_PHONE.has(tab.to) || seen.has(tab.to) || hasPhoneScreen(tab.to)) return;
    seen.add(tab.to);
    const group = (here && PHONE_GROUP[here]) || LAST_GROUP;
    groups.set(group, [...(groups.get(group) ?? []), { to: tab.to, label: tab.label }]);
  };
  tree.forEach((tab) => walk(tab, undefined));
  return [...groups].map(([group, items]) => ({ group, items }));
}

export function withStaffPages<T extends MobileDestination>(
  phone: readonly { group: string; items: T[] }[],
  staff: readonly StaffPageGroup[],
): { group: string; items: (T | MobileDestination)[] }[] {
  const own = new Set(phone.map((g) => g.group));
  const merged = phone.map((g) => ({
    group: g.group,
    items: [...g.items, ...(staff.find((s) => s.group === g.group)?.items ?? [])],
  }));
  const added = staff.filter((s) => !own.has(s.group));
  const system = merged.findIndex((g) => g.group === LAST_GROUP);
  return system === -1 ? [...merged, ...added] : [...merged.slice(0, system), ...added, ...merged.slice(system)];
}

export function findInMenu<T extends MobileDestination>(
  groups: readonly { group: string; items: T[] }[],
  typed: string,
): { group: string; items: T[] }[] {
  const words = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...groups];
  return groups
    .map((g) => ({
      group: g.group,
      items: g.items.filter((it) => {
        const text = `${it.label} ${g.group}`.toLowerCase();
        return words.every((w) => text.includes(w));
      }),
    }))
    .filter((g) => g.items.length > 0);
}

/** The name in the phone's top bar: the menu's own word for the address, else the page's name. */
export function staffPageTitle(tree: readonly NavTab[], location: string): string {
  const find = (tab: NavTab): string | null => {
    if (tab.children) {
      for (const child of tab.children) {
        const hit = find(child);
        if (hit) return hit;
      }
      return null;
    }
    const isIt = tab.to && mobileDestinationMatches(location, tab.to) && (tab.to.includes("?") || !location.includes("?"));
    return isIt ? tab.label : null;
  };
  for (const tab of tree) {
    const hit = find(tab);
    if (hit) return hit;
  }
  return labelForPath(location.split("?")[0].split("#")[0]);
}
