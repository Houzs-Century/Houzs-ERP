import type { SavedViewFilters, StoredLayout } from "./tableLayouts";

/** What a table shows right now, in the shape a saved view stores; `shown` is
 *  the movable columns on screen, in order. */
export interface ViewState {
  layout: StoredLayout;
  filters: SavedViewFilters;
  shown: string[];
}

/** A column the user can move or hide. */
export interface MovableColumn {
  key: string;
  defaultHidden: boolean;
}

/** A view the Views bar can open. `filters` null = a columns-only layout saved
 *  before views existed: opening it keeps the filters on screen (owner
 *  2026-12-02). `ownId` null = a company layout the user cannot edit.
 *  `tableKey` is the server key the row lives under. `canUpdate` is false for a
 *  row kept under an older grid key, whose stored shape differs: it can be
 *  opened, renamed and deleted but not overwritten. `sharedName` = the name a
 *  team-shared layout is published under (a built-in view's team copy is
 *  published under its seed id), null for every other row. `builtIn` = a view
 *  shipped in the code: it can be repaired but never deleted. */
export interface ViewOption {
  ref: string;
  name: string;
  layout: StoredLayout;
  filters: SavedViewFilters | null;
  ownId: number | null;
  tableKey: string;
  canUpdate: boolean;
  sharedName: string | null;
  builtIn: boolean;
}

/** Whether this user can save or delete the view, so a board change is worth
 *  flagging to them. A view nobody here can fix opens without what the board
 *  lost instead of staying red. */
export function canRepairView(
  view: Pick<ViewOption, "ownId" | "sharedName">,
  canManageLayouts: boolean,
): boolean {
  return view.ownId !== null || (view.sharedName !== null && canManageLayouts);
}

/** A layout the table offers, before the Views bar adds its filters. */
export type LayoutOption = Omit<ViewOption, "filters">;

/** One line of the "what changed" summary under the Views bar. */
export interface ViewChange {
  label: string;
  from: string;
  to: string;
}

/** What still makes sense of a view on today's board. */
export interface BoardShape {
  columns: ReadonlyMap<string, string>;
  movable: readonly MovableColumn[];
  pageLabels: Readonly<Partial<Record<string, string>>>;
  pageValues: Readonly<Partial<Record<string, ReadonlyMap<string, string>>>>;
}

export interface ViewProblem {
  kind: "column" | "filter" | "sort";
  key: string;
  text: string;
}

export interface ViewRepair {
  problems: ViewProblem[];
  kept: string[];
  repaired: ViewState;
}

export const EMPTY_FILTERS: SavedViewFilters = { page: {}, sort: null, funnels: {}, search: "" };

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((v) => set.has(v));
};

/** The columns a layout would show on this board, in order: its own order,
 *  then the board's remaining columns, minus hidden and default-hidden ones. */
export function layoutVisibleKeys(layout: StoredLayout, movable: readonly MovableColumn[]): string[] {
  const known = new Set(movable.map((c) => c.key));
  const defaultHidden = new Set(movable.filter((c) => c.defaultHidden).map((c) => c.key));
  const hidden = new Set(layout.hidden);
  const shown = new Set(layout.shown);
  const ordered = layout.order.filter((k) => known.has(k));
  const seen = new Set(ordered);
  return [...ordered, ...[...known].filter((k) => !seen.has(k))].filter(
    (k) => !hidden.has(k) && !(defaultHidden.has(k) && !shown.has(k)),
  );
}

function missingShownKeys(layout: StoredLayout, known: ReadonlySet<string>): string[] {
  const hidden = new Set(layout.hidden);
  return layout.order.filter((k) => !hidden.has(k) && !known.has(k));
}

const funnelText = (values: readonly string[] | undefined): string =>
  values && values.length > 0 ? values.join(", ") : "All";

/**
 * How the screen differs from the view it was opened from. Empty = not
 * changed. A columns-only view (filters null) compares columns only.
 */
export function diffView(
  view: ViewOption,
  current: ViewState,
  shape: BoardShape,
): ViewChange[] {
  const out: ViewChange[] = [];
  const label = (key: string) => shape.columns.get(key) ?? key;
  const f = view.filters;
  if (f) {
    const pageKeys = new Set([...Object.keys(f.page), ...Object.keys(current.filters.page)]);
    for (const key of pageKeys) {
      const was = f.page[key] ?? "";
      const now = current.filters.page[key] ?? "";
      if (was === now) continue;
      const values = shape.pageValues[key];
      out.push({
        label: shape.pageLabels[key] ?? key,
        from: was ? values?.get(was) ?? was : "All",
        to: now ? values?.get(now) ?? now : "All",
      });
    }
    if (f.search !== current.filters.search) {
      out.push({ label: "Search", from: f.search || "(none)", to: current.filters.search || "(none)" });
    }
    const wasSort = f.sort ? `${label(f.sort.key)} ${f.sort.dir === "asc" ? "A-Z" : "Z-A"}` : "Default";
    const nowSort = current.filters.sort
      ? `${label(current.filters.sort.key)} ${current.filters.sort.dir === "asc" ? "A-Z" : "Z-A"}`
      : "Default";
    if (wasSort !== nowSort) out.push({ label: "Sort", from: wasSort, to: nowSort });
    const funnelKeys = new Set([...Object.keys(f.funnels), ...Object.keys(current.filters.funnels)]);
    for (const key of funnelKeys) {
      const was = f.funnels[key] ?? [];
      const now = current.filters.funnels[key] ?? [];
      if (sameSet(was, now)) continue;
      out.push({ label: `${label(key)} filter`, from: funnelText(was), to: funnelText(now) });
    }
  }
  const wasCols = layoutVisibleKeys(view.layout, shape.movable);
  const nowCols = current.shown;
  if (!sameList(wasCols, nowCols)) {
    const added = nowCols.filter((k) => !wasCols.includes(k));
    const removed = wasCols.filter((k) => !nowCols.includes(k));
    const what =
      added.length + removed.length === 0
        ? "order changed"
        : [
            added.length ? `+${added.map(label).join(", ")}` : "",
            removed.length ? `-${removed.map(label).join(", ")}` : "",
          ]
            .filter(Boolean)
            .join("  ");
    out.push({ label: "Columns", from: `${wasCols.length} shown`, to: `${nowCols.length} shown (${what})` });
  }
  return out;
}

/**
 * Check a view against today's board. A column, filter or sort the board no
 * longer has is a problem; `repaired` is the view without them — what "Keep
 * the rest" saves. No problems = the view opens as saved.
 */
export function checkView(view: ViewOption, shape: BoardShape): ViewRepair {
  const known = new Set(shape.columns.keys());
  const problems: ViewProblem[] = [];
  const kept: string[] = [];
  const keep = (keys: readonly string[]) => keys.filter((k) => known.has(k));

  const shownGone = missingShownKeys(view.layout, known);
  for (const key of [...shownGone, ...view.layout.pinned, ...view.layout.groupBy]) {
    if (known.has(key) || problems.some((p) => p.kind === "column" && p.key === key)) continue;
    problems.push({ kind: "column", key, text: `Column "${key}" is no longer on this board` });
  }
  const layout: StoredLayout = {
    order: keep(view.layout.order),
    hidden: keep(view.layout.hidden),
    shown: keep(view.layout.shown),
    widths: Object.fromEntries(Object.entries(view.layout.widths).filter(([k]) => known.has(k))),
    pinned: keep(view.layout.pinned),
    pinnedRight: keep(view.layout.pinnedRight),
    groupBy: keep(view.layout.groupBy),
  };
  const shownKept = layoutVisibleKeys(layout, shape.movable).length;
  if (shownKept > 0) kept.push(`${shownKept} columns, their order and widths`);

  let filters: SavedViewFilters | null = null;
  if (view.filters) {
    const f = view.filters;
    const page: Record<string, string> = {};
    for (const [key, value] of Object.entries(f.page)) {
      const label = shape.pageLabels[key] ?? key;
      const values = shape.pageValues[key];
      if (!values || values.has(value)) {
        page[key] = value;
        kept.push(`${label}: ${values?.get(value) ?? value}`);
      } else {
        problems.push({
          kind: "filter",
          key,
          text: `${label} "${value}" is no longer on this board, so ${label} becomes All`,
        });
      }
    }
    let sort = f.sort;
    if (sort && !known.has(sort.key)) {
      problems.push({ kind: "sort", key: sort.key, text: `Sort by "${sort.key}" is no longer possible` });
      sort = null;
    } else if (sort) {
      kept.push(`Sort: ${shape.columns.get(sort.key) ?? sort.key}`);
    }
    const funnels: Record<string, string[]> = {};
    for (const [key, values] of Object.entries(f.funnels)) {
      if (known.has(key)) {
        funnels[key] = values;
        kept.push(`${shape.columns.get(key) ?? key} filter: ${funnelText(values)}`);
      } else {
        problems.push({ kind: "filter", key, text: `Filter on column "${key}" is no longer on this board` });
      }
    }
    if (f.search) kept.push(`Search: ${f.search}`);
    filters = { page, sort, funnels, search: f.search };
  }
  return {
    problems,
    kept,
    repaired: { layout, filters: filters ?? EMPTY_FILTERS, shown: layoutVisibleKeys(layout, shape.movable) },
  };
}

/** A name not already in use, for "Save as new view" suggestions. */
export function nextViewName(base: string, taken: readonly string[]): string {
  const lower = new Set(taken.map((t) => t.toLowerCase()));
  if (!lower.has(base.toLowerCase())) return base;
  for (let i = 2; i < 100; i += 1) {
    const name = `${base} ${i}`;
    if (!lower.has(name.toLowerCase())) return name;
  }
  return `${base} ${Date.now()}`;
}

/** Whether the board should reopen the remembered view on load. A link that
 *  carries its own page filters wins over a remembered view whose saved filters
 *  differ (owner 2026-12-02); a columns-only view keeps the link's filters, so
 *  it still opens. `linked` null = the page was not opened from such a link. */
export function reopenRememberedView(
  view: Pick<ViewOption, "filters">,
  linked: Readonly<Record<string, string>> | null,
): boolean {
  if (linked === null || view.filters === null) return true;
  const saved = view.filters.page;
  const keys = new Set([...Object.keys(saved), ...Object.keys(linked)]);
  return [...keys].every((k) => (saved[k] ?? "") === (linked[k] ?? ""));
}
