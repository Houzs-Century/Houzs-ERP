import type { NavTab } from "./Sidebar";

export function menuWords(typed: string): string[] {
  return typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** True when every typed word is somewhere in a page's name or the names of the groups above it. */
export function menuNamesMatch(words: readonly string[], names: readonly string[]): boolean {
  const text = names.join(" ").toLowerCase();
  return words.every((w) => text.includes(w));
}

/**
 * The menu cut down to what was typed, groups kept so a page is found where it
 * lives. `tabs` is the menu already filtered to what this person may open. A
 * page listed under two groups is offered once.
 */
export function findInNav(tabs: readonly NavTab[], typed: string): NavTab[] {
  const words = menuWords(typed);
  if (words.length === 0) return [...tabs];
  const seen = new Set<string>();
  const walk = (tab: NavTab, above: readonly string[]): NavTab | null => {
    const names = [...above, tab.label];
    if (tab.children && !(tab.collapsed && menuNamesMatch(words, names))) {
      const children = tab.children.map((c) => walk(c, names)).filter((c): c is NavTab => c !== null);
      return children.length > 0 ? { ...tab, collapsed: false, children } : null;
    }
    if (!menuNamesMatch(words, names)) return null;
    if (tab.to && !tab.children) {
      if (seen.has(tab.to)) return null;
      seen.add(tab.to);
    }
    return tab;
  };
  return tabs.map((t) => walk(t, [])).filter((t): t is NavTab => t !== null);
}

/** The pages of a menu from top to bottom, as the arrow keys step through them. */
export function navPages(tabs: readonly NavTab[], collapsedTo: (tab: NavTab) => string | undefined): string[] {
  return tabs.flatMap((t) => {
    if (t.collapsed && t.children) return collapsedTo(t) ?? [];
    if (t.children) return navPages(t.children, collapsedTo);
    return t.to ?? [];
  });
}

/** The ids of the groups that must be open for the page `to` to show in the menu. */
export function groupsAbove(tabs: readonly NavTab[], to: string): string[] {
  const find = (level: readonly NavTab[]): string[] | null => {
    for (const tab of level) {
      if (!tab.children) {
        if (tab.to === to) return [];
        continue;
      }
      const deeper = find(tab.children);
      if (deeper) return tab.collapsed ? [] : [tab.groupId || tab.label, ...deeper];
    }
    return null;
  };
  return find(tabs) ?? [];
}
