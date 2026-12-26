/** The address of the computer page that does what a phone screen shows. */
export type ScreenLike = {
  t: string;
  key?: string;
  row?: unknown;
  id?: unknown;
  dsNo?: string;
  opened?: { id: number };
  projectId?: number;
};

const SCREEN_PAGES: Partial<Record<string, string>> = {
  amendments: "/scm/amendments",
  "po-amendments": "/scm/po-amendments",
  "driver-problems": "/scm/driver-problems",
  racks: "/scm/warehouses/racks",
  "dead-stock": "/scm/dead-stock",
  "fair-report": "/reports/fair-report",
  "delivery-planning": "/scm/delivery-planning",
  pms: "/projects?view=list",
  mail: "/mail-center",
  roles: "/team?tab=roles",
  announcements: "/announcements",
};

const TEAM_PAGES: Partial<Record<string, string>> = {
  members: "/team?tab=members",
  departments: "/team?tab=departments",
};

const LISTS_WITHOUT_A_ROW_PAGE = new Set([
  "/scm/products", "/scm/fleet", "/scm/drivers", "/scm/warehouses", "/scm/inventory",
  "/scm/helpers", "/scm/delivery-planning-regions", "/scm/accounting",
]);

export function computerAddress(screen: ScreenLike, lists: Partial<Record<string, string>>): string | null {
  const list = screen.key ? TEAM_PAGES[screen.key] ?? lists[screen.key] : undefined;
  if (screen.t === "module") return list ?? null;
  if (screen.t === "module-detail") {
    if (!list) return null;
    const row = (screen.row ?? {}) as { id?: unknown; doc_no?: unknown };
    const ref = list === "/scm/consignment-orders" ? row.doc_no : row.id;
    const hasRowPage = !LISTS_WITHOUT_A_ROW_PAGE.has(list) && !list.startsWith("/team");
    return hasRowPage && ref != null ? `${list}/${encodeURIComponent(String(ref))}` : list;
  }
  if (screen.t === "po-amendment-detail") return `/scm/po-amendments/${String(screen.id)}`;
  if (screen.t === "ds-detail") return screen.dsNo ? `/scm/ds/${encodeURIComponent(screen.dsNo)}` : null;
  if (screen.t === "service") return screen.opened ? `/assr/${screen.opened.id}` : "/assr?view=cases";
  if (screen.t === "pms" && screen.projectId != null) return `/projects/${screen.projectId}`;
  return SCREEN_PAGES[screen.t] ?? null;
}
