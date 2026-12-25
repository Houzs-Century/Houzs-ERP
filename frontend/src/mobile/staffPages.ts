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
    const rows = groups.get(group) ?? [];
    if (rows.some((row) => row.label === tab.label)) return;
    groups.set(group, [...rows, { to: tab.to, label: tab.label }]);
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

const OVERVIEWS: readonly MobileDestination[] = [
  { to: "/overview", label: "My Overview" },
  { to: "/projects?view=finances", label: "Project Overview" },
  { to: "/assr?view=metrics", label: "Quality Overview" },
  { to: "/scm/logistic-overview", label: "Logistic Overview" },
  { to: "/scm/procurement-overview", label: "Procurement Overview" },
  { to: "/scm/finance-dashboard", label: "Finance Dashboard" },
  { to: "/fleet-health", label: "Fleet Health", fullPage: true },
];

const MY_WORK = ["/hr/punch", "/scm/delivery-planning-driver", "/scm/fleet-day", "/scm/loading-list", "/scm/delivery-orders", "/scm/stock-transfers", "/scm/warehouses/racks", "/scm/stock-takes", "/fleet-health"];

type MenuGroup = { group: string; items: MobileDestination[] };

/**
 * The menu in the order this person's day needs it. An office or shop job starts with the overviews;
 * a driver or warehouse person starts with their own work, and finds the overviews at the end.
 */
export function menuForJob(groups: readonly MenuGroup[], { onTheRoad }: { onTheRoad: boolean }): MenuGroup[] {
  const [overviews, ...rest] = overviewsFirst(groups);
  if (!onTheRoad) return [overviews, ...rest];
  const all = rest.flatMap((g) => g.items);
  const mine = MY_WORK.flatMap((to) => all.filter((it) => it.to === to).slice(0, 1));
  return [
    { group: "My work", items: mine },
    ...rest.map((g) => ({ group: g.group, items: g.items.filter((it) => !mine.includes(it)) })),
    overviews,
  ].filter((g) => g.items.length > 0);
}

/** The menu with every overview this person may open together, as the first group. */
export function overviewsFirst(
  groups: readonly { group: string; items: MobileDestination[] }[],
): { group: string; items: MobileDestination[] }[] {
  const offered = new Set(groups.flatMap((g) => g.items.map((it) => it.to)));
  const isOverview = (it: MobileDestination) => OVERVIEWS.some((o) => o.to === it.to && !o.fullPage);
  return [
    { group: "Overviews", items: OVERVIEWS.filter((o) => o.to === "/overview" || offered.has(o.to)) },
    ...groups
      .map((g) => ({ group: g.group, items: g.items.filter((it) => !isOverview(it)) }))
      .filter((g) => g.items.length > 0),
  ];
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
