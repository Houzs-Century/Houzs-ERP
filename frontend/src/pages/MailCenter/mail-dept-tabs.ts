/** The fields the department tabs read from a mailbox (desktop and mobile address shapes both have them). */
export type TabMailbox = {
  address: string;
  active: boolean;
  assignedDept?: string | null;
  assignedUserName?: string | null;
  departmentId?: number | null;
  departmentName?: string | null;
  ownerDepartmentId?: number | null;
  ownerDepartmentName?: string | null;
};

/** One mailbox's inbox figures from GET /api/mail-center/dept-summary. */
export type MailboxStat = { address: string; unread: number; open: number; oldestUnansweredAt: string | null };

export type DeptSummary = { companyScope: boolean; myDepartmentIds: number[]; mailboxes: MailboxStat[] };

export type DeptTab<M extends TabMailbox = TabMailbox> = {
  id: string;
  departmentId: number | null;
  name: string;
  mailboxes: M[];
  unread: number;
  open: number;
  oldestUnansweredAt: string | null;
};

export const ALL_TAB = "all";
export const OVERVIEW_TAB = "overview";
export const OTHER_TAB = "other";
export const OTHER_NAME = "Other";

export const shortDeptName = (name: string): string => name.trim().replace(/\s+department$/i, "").trim();

/** A shared mailbox's own department, else its owner's department; null is "Other". */
export function tabDepartmentId(m: TabMailbox): number | null {
  return m.departmentId ?? m.ownerDepartmentId ?? null;
}

function nameFor(id: number, all: readonly TabMailbox[]): string {
  for (const m of all) if (m.departmentId === id && (m.departmentName ?? "").trim()) return shortDeptName(m.departmentName ?? "");
  for (const m of all) if (m.ownerDepartmentId === id && (m.ownerDepartmentName ?? "").trim()) return shortDeptName(m.ownerDepartmentName ?? "");
  for (const m of all) if (m.departmentId === id && (m.assignedDept ?? "").trim()) return shortDeptName(m.assignedDept ?? "");
  return `Department ${id}`;
}

function earlier(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) <= Date.parse(b) ? a : b;
}

/** Inside a tab: the shared department mailbox first, then people by name. */
export function tabMailboxOrder(x: TabMailbox, y: TabMailbox): number {
  const sx = (x.assignedUserName ?? "").trim() ? 1 : 0;
  const sy = (y.assignedUserName ?? "").trim() ? 1 : 0;
  if (sx !== sy) return sx - sy;
  return (x.assignedUserName || x.address || "").localeCompare(y.assignedUserName || y.address || "");
}

/** One tab per department with at least one active mailbox, by name, "Other" last. */
export function deptTabs<M extends TabMailbox>(mailboxes: readonly M[], stats: readonly MailboxStat[]): DeptTab<M>[] {
  const active = mailboxes.filter((m) => m.active);
  const statOf = new Map(stats.map((s) => [s.address.toLowerCase(), s]));
  const byId = new Map<string, DeptTab<M>>();
  for (const m of active) {
    const departmentId = tabDepartmentId(m);
    const id = departmentId == null ? OTHER_TAB : String(departmentId);
    let tab = byId.get(id);
    if (!tab) {
      tab = {
        id,
        departmentId,
        name: departmentId == null ? OTHER_NAME : nameFor(departmentId, active),
        mailboxes: [],
        unread: 0,
        open: 0,
        oldestUnansweredAt: null,
      };
      byId.set(id, tab);
    }
    tab.mailboxes.push(m);
    const s = statOf.get(m.address.toLowerCase());
    if (s) {
      tab.unread += s.unread;
      tab.open += s.open;
      tab.oldestUnansweredAt = earlier(tab.oldestUnansweredAt, s.oldestUnansweredAt);
    }
  }
  for (const t of byId.values()) t.mailboxes.sort(tabMailboxOrder);
  return [...byId.values()].sort((a, b) => {
    if ((a.id === OTHER_TAB) !== (b.id === OTHER_TAB)) return a.id === OTHER_TAB ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
}

/** The tab shown with no choice in the URL: the person's own department, else All (or the only tab). */
export function defaultDeptTab(tabs: readonly DeptTab[], myDepartmentIds: readonly number[]): string {
  for (const id of myDepartmentIds) if (tabs.some((t) => t.departmentId === id)) return String(id);
  if (tabs.length === 1) return tabs[0].id;
  return ALL_TAB;
}

/** Whether the strip offers an "All" tab: only when the person sees more than one department. */
export const showsAllTab = (tabs: readonly DeptTab[]): boolean => tabs.length > 1;

/** The tab to show for `?dept=`: a known choice is kept, anything else falls back to the default. */
export function resolveDeptTab(
  param: string | null,
  tabs: readonly DeptTab[],
  companyScope: boolean,
  myDepartmentIds: readonly number[],
): string {
  if (param === OVERVIEW_TAB && companyScope) return OVERVIEW_TAB;
  if (param === ALL_TAB && showsAllTab(tabs)) return ALL_TAB;
  if (param && tabs.some((t) => t.id === param)) return param;
  return defaultDeptTab(tabs, myDepartmentIds);
}

/** The mailbox addresses the list asks for under a tab; null = no narrowing (All, or no tabs yet). */
export function tabMailboxAddresses(tabId: string, tabs: readonly DeptTab[]): string[] | null {
  const tab = tabs.find((t) => t.id === tabId);
  return tab ? tab.mailboxes.map((m) => m.address) : null;
}

/** The short chip on a list row naming the mailbox that received the mail. */
export function mailboxChipLabel(address: string): string {
  const at = address.indexOf("@");
  return at > 0 ? address.slice(0, at) : address;
}

/** "3 days" / "5 hours" / "under an hour" since `iso`; empty when there is none. */
export function waitingAge(iso: string | null, now: number): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const hours = Math.floor(Math.max(0, now - t) / 3_600_000);
  if (hours < 1) return "under an hour";
  if (hours < 24) return hours === 1 ? "1 hour" : `${hours} hours`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day" : `${days} days`;
}
