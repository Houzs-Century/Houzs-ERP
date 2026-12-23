type Row = { id: string; state: string; blocked?: string; module?: string; typed?: unknown };

/** How many changes the list shows before "Show more". */
export const PAGE_SIZE = 50;

/** Ids that may be ticked, in list order: the person's own waiting changes they may approve. One where they type a password or PIN is left out - it is approved on its own, with the box filled in (owner 2026-12-22). */
export function selectableIds(rows: readonly Row[]): string[] {
  return rows.filter((r) => r.state === "waiting" && !r.blocked && !r.typed).map((r) => r.id);
}

/** Tick or untick one id. */
export function toggleOne(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (!next.delete(id)) next.add(id);
  return next;
}

/** "all" | "some" | "none" of these ids ticked, for the Select all box. */
export function selectAllState(selected: ReadonlySet<string>, ids: readonly string[]): "all" | "some" | "none" {
  const n = ids.filter((id) => selected.has(id)).length;
  return n === 0 ? "none" : n === ids.length ? "all" : "some";
}

/** The modules in a list with how many changes each has, most first. */
export function modulesOf(rows: readonly Row[]): { module: string; count: number }[] {
  const n = new Map<string, number>();
  for (const r of rows) if (r.module) n.set(r.module, (n.get(r.module) ?? 0) + 1);
  return [...n].map(([module, count]) => ({ module, count })).sort((a, b) => b.count - a.count || a.module.localeCompare(b.module));
}
