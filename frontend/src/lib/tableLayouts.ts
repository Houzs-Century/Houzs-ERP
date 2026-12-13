// Server-stored column layouts — the account-level half of the Columns panel
// (owner 2026-08-01). Backend: routes/tableLayouts.ts, mig 0236 / D1 142.
//
// Two things live here, both fed by ONE boot request:
//
//   • MINE — this user's arrangement per table, so it follows the account to
//     another machine instead of dying with a localStorage.
//   • DEFAULTS — each company's admin-set default view, offered in the Columns
//     panel as a one-click preset (including the OTHER company's, which is the
//     ask this feature started from) and used as the baseline for anyone who
//     has never arranged that table.
//
// ── localStorage STAYS THE RENDER SOURCE ──────────────────────────────────
// DataTable reads its prefs synchronously from localStorage, which is what
// makes a list render with the right columns on the FIRST paint. This module
// does not change that: it hydrates those same keys from the server once, then
// mirrors every later change back up. So the server is a sync channel, not a
// dependency — offline, pre-migration, or with the request failing, every table
// behaves exactly as it did before this existed.
//
// Nothing here runs until `hydrateTableLayouts()` succeeds. Before that the
// module is inert: no writes, no extra storage keys, no pushes. That is what
// keeps unit tests (and a logged-out tab) on the old code path exactly.

import { api } from "../api/client";
import { getActiveCompanyId } from "./activeCompany";
import {
  isSharedDataGridStorageKey,
  readDataGridLayout,
  writeDataGridLayout,
} from "../vendor/scm/components/dataGridLayoutStorage";

/** The persisted shape of one table's layout. Filters / sort / card-vs-table
 *  are deliberately NOT here: those are working state, not a layout. */
export interface StoredLayout {
  order: string[];
  hidden: string[];
  shown: string[];
  widths: Record<string, number>;
  pinned: string[];
  /** Columns frozen to the RIGHT edge (owner 2026-08-03). A second list rather
   *  than a reshaped `pinned`: every stored layout and every browser already
   *  holds the flat one. */
  pinnedRight: string[];
  groupBy: string[];
}

export const EMPTY_LAYOUT: StoredLayout = {
  order: [],
  hidden: [],
  shown: [],
  widths: {},
  pinned: [],
  pinnedRight: [],
  groupBy: [],
};

/**
 * Which grid a saved row belongs to, and therefore which localStorage shape it
 * hydrates into. The app runs TWO table components that persist columns
 * differently — five `dt:<part>:<key>` entries for DataTable, one JSON blob
 * under `<storageKey>::c<company>` for the vendored SCM DataGrid. The server
 * stores one shape for both; the prefix on the table key is what tells them
 * apart on the way back down, so hydration can never write one component's
 * shape into the other's key.
 */
export type LayoutFamily = "dt" | "dg";

export const DG_PREFIX = "dg:";

/** Server table key for a vendored-DataGrid list. */
export const dataGridTableKey = (storageKey: string): string => `${DG_PREFIX}${storageKey}`;

const familyOf = (tableKey: string): LayoutFamily =>
  tableKey.startsWith(DG_PREFIX) ? "dg" : "dt";

export interface LayoutCompany {
  id: number;
  code: string;
  name: string;
}

/** A column set the user saved and can switch back to (mig 0239). Switching
 *  COPIES it into the live arrangement — it is data, not a pointer, which is
 *  why saving one never disturbs the sync of what is on screen. */
export interface NamedLayout {
  id: number;
  name: string;
  layout: StoredLayout;
}

/** A read-only, code-shipped layout a page offers in the picker for everyone —
 *  independent of the per-user saved layouts and the per-company default above.
 *  Instances live with the page that defines them (e.g. the Delivery Planning
 *  board); the grid renders them first and copies one into the live arrangement
 *  when picked, exactly like a saved layout, but they cannot be edited. */
export interface LayoutSeed {
  id: string;
  label: string;
  layout: StoredLayout;
}

/** A saved view's filters (owner 2026-12-02), stored beside its columns. */
export interface SavedViewFilters {
  page: Record<string, string>;
  sort: { key: string; dir: "asc" | "desc" } | null;
  funnels: Record<string, string[]>;
  search: string;
}

/** `viewFilters`: filters of the user's named rows that are views, by row id; a
 *  named row with no entry is a columns-only layout saved before views existed.
 *  `activeViews`: the view last opened on each table, in the active company. */
export interface TableLayoutsSnapshot {
  ready: boolean;
  companies: LayoutCompany[];
  activeCompanyId: number | null;
  canManageDefaults: boolean;
  canManageLayouts: boolean;
  defaults: Record<string, Record<string, StoredLayout>>;
  defaultNames: Record<string, Record<string, string>>;
  myLayouts: Record<string, NamedLayout[]>;
  sharedLayouts: Record<string, NamedLayout[]>;
  viewFilters: Partial<Record<number, SavedViewFilters>>;
  activeViews: Partial<Record<string, string>>;
  epoch: number;
}

const EMPTY: TableLayoutsSnapshot = {
  ready: false,
  companies: [],
  activeCompanyId: null,
  canManageDefaults: false,
  canManageLayouts: false,
  defaults: {},
  defaultNames: {},
  myLayouts: {},
  sharedLayouts: {},
  viewFilters: {},
  activeViews: {},
  epoch: 0,
};

let snapshot: TableLayoutsSnapshot = EMPTY;
const listeners = new Set<() => void>();

function emit(next: TableLayoutsSnapshot): void {
  snapshot = next;
  for (const fn of listeners) fn();
}

export function subscribeTableLayouts(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getTableLayoutsSnapshot(): TableLayoutsSnapshot {
  return snapshot;
}

/** Test seam: drop everything back to the inert pre-hydration state. */
export function __resetTableLayoutsForTest(): void {
  for (const timer of pushTimers.values()) clearTimeout(timer);
  pushTimers.clear();
  emit(EMPTY);
}


export function layoutIdKey(baseIdKey: string, companyId: number | null): string {
  return companyId != null ? `c${companyId}:${baseIdKey}` : baseIdKey;
}

/** The vendored DataGrid's own rule (see its `scopedStorageKey`) — a different
 *  shape from DataTable's, which is exactly why the family prefix exists.
 *  The cross-company SHARED queue boards (isSharedDataGridStorageKey) stay
 *  UNscoped: one queue, one layout, whatever company the window is on — the
 *  marker key below follows automatically, so hydration and pushes agree. */
export function dataGridIdKey(storageKey: string, companyId: number | null): string {
  if (isSharedDataGridStorageKey(storageKey)) return storageKey;
  return companyId != null ? `${storageKey}::c${companyId}` : storageKey;
}

const PARTS = ["order", "hidden", "shown", "widths", "pinned", "pinnedr", "groupby"] as const;

const syncKey = (idKey: string) => `dt:sync:${idKey}`;

function localTarget(tableKey: string, companyId: number | null) {
  if (familyOf(tableKey) === "dg") {
    const storageKey = tableKey.slice(DG_PREFIX.length);
    return {
      family: "dg" as const,
      idKey: dataGridIdKey(storageKey, companyId),
      marker: `dt:sync:dg:${dataGridIdKey(storageKey, companyId)}`,
    };
  }
  const idKey = isSharedDataGridStorageKey(tableKey) ? tableKey : layoutIdKey(tableKey, companyId);
  return { family: "dt" as const, idKey, marker: syncKey(idKey) };
}

function readLocal(tableKey: string, companyId: number | null): StoredLayout {
  const target = localTarget(tableKey, companyId);
  if (target.family === "dg") {
    const grid = readDataGridLayout(target.idKey);
    return {
      ...EMPTY_LAYOUT,
      order: grid.order,
      hidden: grid.hidden,
      widths: grid.widths,
      pinned: grid.pinned,
      groupBy: grid.groupBy,
    };
  }
  const read = <T>(part: string, fallback: T): T => {
    try {
      const raw = localStorage.getItem(`dt:${part}:${target.idKey}`);
      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  };
  return {
    ...EMPTY_LAYOUT,
    order: read<string[]>("order", []),
    hidden: read<string[]>("hidden", []),
    shown: read<string[]>("shown", []),
    widths: read<Record<string, number>>("widths", {}),
    pinned: read<string[]>("pinned", []),
    pinnedRight: read<string[]>("pinnedr", []),
    groupBy: read<string[]>("groupby", []),
  };
}

function writeLocal(tableKey: string, companyId: number | null, layout: StoredLayout): void {
  const target = localTarget(tableKey, companyId);
  try {
    if (target.family === "dg") {
      const current = readDataGridLayout(target.idKey);
      writeDataGridLayout(target.idKey, {
        order: layout.order,
        hidden: layout.hidden,
        widths: layout.widths,
        pinned: layout.pinned,
        groupBy: layout.groupBy,
        sort: current.sort,
      });
      return;
    }
    for (const part of PARTS) {
      const value =
        part === "pinnedr" ? layout.pinnedRight : part === "groupby" ? layout.groupBy : layout[part];
      localStorage.setItem(`dt:${part}:${target.idKey}`, JSON.stringify(value));
    }
  } catch {
  }
}

export function isEmptyLayout(layout: StoredLayout): boolean {
  return (
    layout.order.length === 0 &&
    layout.hidden.length === 0 &&
    layout.shown.length === 0 &&
    layout.pinned.length === 0 &&
    layout.pinnedRight.length === 0 &&
    layout.groupBy.length === 0 &&
    Object.keys(layout.widths).length === 0
  );
}

/** Stable serialisation for the "did this change?" comparisons. Key order is
 *  fixed, and widths are sorted, so two equal layouts never serialise apart.
 *  Exported because DataTable uses the same string to decide whether a render
 *  actually moved the layout or merely re-created the arrays. */
export function serializeLayout(layout: StoredLayout): string {
  const widths: Record<string, number> = {};
  for (const k of Object.keys(layout.widths).sort()) widths[k] = layout.widths[k]!;
  return JSON.stringify({
    order: layout.order,
    hidden: layout.hidden,
    shown: layout.shown,
    widths,
    pinned: layout.pinned,
    pinnedRight: layout.pinnedRight,
    groupBy: layout.groupBy,
  });
}


interface LayoutsResponse {
  companies?: LayoutCompany[];
  activeCompanyId?: number | null;
  canManageDefaults?: boolean;
  canManageLayouts?: boolean;
  defaults?: Record<string, Record<string, StoredLayout>>;
  defaultNames?: Record<string, Record<string, string>>;
  mine?: Record<string, { layout: StoredLayout; updatedAt: string | null }>;
  myLayouts?: Record<
    string,
    Array<{ id: number; name: string; layout: StoredLayout; filters?: SavedViewFilters | null }>
  >;
  sharedLayouts?: Record<string, Array<{ id: number; name: string; layout: StoredLayout }>>;
  activeViews?: Record<string, string>;
}

function collectViewFilters(raw: LayoutsResponse["myLayouts"]): Record<number, SavedViewFilters> {
  const out: Record<number, SavedViewFilters> = {};
  for (const list of Object.values(raw ?? {})) {
    if (!Array.isArray(list)) continue;
    for (const l of list) {
      if (l.filters && Number.isFinite(Number(l.id))) out[Number(l.id)] = normalizeFilters(l.filters);
    }
  }
  return out;
}

export function normalizeFilters(raw: unknown): SavedViewFilters {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const page: Record<string, string> = {};
  if (r.page && typeof r.page === "object") {
    for (const [k, v] of Object.entries(r.page as Record<string, unknown>)) {
      if (typeof v === "string") page[k] = v;
    }
  }
  const sortRaw = r.sort as { key?: unknown; dir?: unknown } | null | undefined;
  const sort =
    sortRaw && typeof sortRaw.key === "string" && (sortRaw.dir === "asc" || sortRaw.dir === "desc")
      ? { key: sortRaw.key, dir: sortRaw.dir as "asc" | "desc" }
      : null;
  const funnels: Record<string, string[]> = {};
  if (r.funnels && typeof r.funnels === "object") {
    for (const [k, v] of Object.entries(r.funnels as Record<string, unknown>)) {
      if (!Array.isArray(v)) continue;
      const values = v.filter((x): x is string => typeof x === "string");
      if (values.length > 0) funnels[k] = values;
    }
  }
  return { page, sort, funnels, search: typeof r.search === "string" ? r.search : "" };
}

function normalizeNamed(
  raw: LayoutsResponse["myLayouts"],
): Record<string, NamedLayout[]> {
  const out: Record<string, NamedLayout[]> = {};
  for (const [tableKey, list] of Object.entries(raw ?? {})) {
    if (!Array.isArray(list)) continue;
    out[tableKey] = list
      .filter((l) => l && typeof l.name === "string" && Number.isFinite(Number(l.id)))
      .map((l) => ({ id: Number(l.id), name: l.name, layout: normalize(l.layout) }));
  }
  return out;
}

function normalize(raw: unknown): StoredLayout {
  const r = (raw ?? {}) as Partial<StoredLayout>;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const widths: Record<string, number> = {};
  if (r.widths && typeof r.widths === "object") {
    for (const [k, v] of Object.entries(r.widths)) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) widths[k] = n;
    }
  }
  return {
    order: list(r.order),
    hidden: list(r.hidden),
    shown: list(r.shown),
    widths,
    pinned: list(r.pinned),
    pinnedRight: list(r.pinnedRight),
    groupBy: list(r.groupBy),
  };
}

let hydrating: Promise<void> | null = null;

/**
 * Fetch this user's layouts + every company default, once per session.
 *
 * Adoption rule: the server copy wins UNLESS this browser holds edits it never
 * managed to push (localStorage differs from the last-pushed marker) — those
 * are re-pushed instead of being thrown away. A browser that has never pushed
 * has no marker, and the server simply has no row for a table nobody has saved,
 * so today's users lose nothing on first run.
 */
export async function hydrateTableLayouts(): Promise<void> {
  if (hydrating) return hydrating;
  hydrating = (async () => {
    let res: LayoutsResponse;
    try {
      res = await api.get<LayoutsResponse>("/api/table-layouts");
    } catch {
      hydrating = null;
      return;
    }
    const companyId = getActiveCompanyId();
    let changed = false;
    const repush: Array<[string, StoredLayout]> = [];

    for (const [tableKey, entry] of Object.entries(res.mine ?? {})) {
      const marker = localTarget(tableKey, companyId).marker;
      const server = normalize(entry?.layout);
      const local = readLocal(tableKey, companyId);
      const lastPushed = (() => {
        try {
          return localStorage.getItem(marker);
        } catch {
          return null;
        }
      })();
      const localSerialized = serializeLayout(local);
      if (lastPushed !== null && lastPushed !== localSerialized) {
        repush.push([tableKey, local]);
        continue;
      }
      if (localSerialized === serializeLayout(server)) continue;
      writeLocal(tableKey, companyId, server);
      try {
        localStorage.setItem(marker, serializeLayout(server));
      } catch {
      }
      changed = true;
    }

    emit({
      ready: true,
      companies: Array.isArray(res.companies) ? res.companies : [],
      activeCompanyId: res.activeCompanyId ?? null,
      canManageDefaults: Boolean(res.canManageDefaults),
      canManageLayouts: Boolean(res.canManageLayouts),
      defaultNames: res.defaultNames ?? {},
      myLayouts: normalizeNamed(res.myLayouts),
      sharedLayouts: normalizeNamed(res.sharedLayouts),
      viewFilters: collectViewFilters(res.myLayouts),
      activeViews: res.activeViews ?? {},
      defaults: Object.fromEntries(
        Object.entries(res.defaults ?? {}).map(([cid, tables]) => [
          cid,
          Object.fromEntries(
            Object.entries(tables ?? {}).map(([t, l]) => [t, normalize(l)]),
          ),
        ]),
      ),
      epoch: snapshot.epoch + (changed ? 1 : 0),
    });

    for (const [tableKey, layout] of repush) saveMyLayout(tableKey, layout);
    hydrating = null;
  })();
  return hydrating;
}


const pushTimers = new Map<string, ReturnType<typeof setTimeout>>();
const PUSH_DELAY_MS = 1200;

/**
 * Mirror a table's layout to the server, debounced per table — a column drag
 * fires a burst of pref writes and only the last one is worth a request.
 *
 * An EMPTY layout is a delete, not an empty row: "I reset this table" and "I
 * never touched it" must read the same on the next machine, or a reset would
 * be undone by the next hydration.
 */
export function saveMyLayout(tableKey: string, layout: StoredLayout): void {
  if (!snapshot.ready) return;
  const existing = pushTimers.get(tableKey);
  if (existing) clearTimeout(existing);
  pushTimers.set(
    tableKey,
    setTimeout(() => {
      pushTimers.delete(tableKey);
      const marker = localTarget(tableKey, getActiveCompanyId()).marker;
      const done = () => {
        try {
          localStorage.setItem(marker, serializeLayout(layout));
        } catch {
        }
      };
      const path = `/api/table-layouts/${encodeURIComponent(tableKey)}`;
      const request = isEmptyLayout(layout)
        ? api.del(path)
        : api.put(path, { layout });
      request.then(done).catch(() => {});
    }, PUSH_DELAY_MS),
  );
}

/** Write (or clear, with an empty layout) the ACTIVE company's default view.
 *  Gated to settings.manage server-side; `canManageDefaults` mirrors that. */
export async function saveCompanyDefault(
  baseIdKey: string,
  layout: StoredLayout,
): Promise<void> {
  const path = `/api/table-layouts/${encodeURIComponent(baseIdKey)}/default`;
  const companyId = snapshot.activeCompanyId;
  if (isEmptyLayout(layout)) await api.del(path);
  else await api.put(path, { layout });
  if (companyId == null) return;
  const cid = String(companyId);
  const tables = { ...(snapshot.defaults[cid] ?? {}) };
  if (isEmptyLayout(layout)) delete tables[baseIdKey];
  else tables[baseIdKey] = layout;
  emit({ ...snapshot, defaults: { ...snapshot.defaults, [cid]: tables } });
}


function putMyLayouts(tableKey: string, list: NamedLayout[]): void {
  emit({
    ...snapshot,
    myLayouts: {
      ...snapshot.myLayouts,
      [tableKey]: [...list].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
      ),
    },
  });
}

/** Save the given columns as a NEW layout. Duplicating is the same call with
 *  the source's layout — one path, so the two cannot drift. */
export async function createNamedLayout(
  tableKey: string,
  name: string,
  layout: StoredLayout,
): Promise<NamedLayout> {
  const res = await api.post<{ layout: NamedLayout }>(
    `/api/table-layouts/${encodeURIComponent(tableKey)}/layouts`,
    { name, layout },
  );
  const created: NamedLayout = {
    id: Number(res.layout.id),
    name: res.layout.name,
    layout: res.layout.layout,
  };
  putMyLayouts(tableKey, [...(snapshot.myLayouts[tableKey] ?? []), created]);
  return created;
}

/** Replace a saved layout's COLUMNS with the given ones — the other half of
 *  rename. Without it a layout could only be created, and "fix the one I
 *  already have" meant delete-and-recreate under the same name. */
export async function updateNamedLayout(
  tableKey: string,
  id: number,
  layout: StoredLayout,
): Promise<void> {
  await api.put(`/api/table-layouts/${encodeURIComponent(tableKey)}/layouts/${id}`, { layout });
  putMyLayouts(
    tableKey,
    (snapshot.myLayouts[tableKey] ?? []).map((l) => (l.id === id ? { ...l, layout } : l)),
  );
}

export async function renameNamedLayout(
  tableKey: string,
  id: number,
  name: string,
): Promise<void> {
  await api.patch(`/api/table-layouts/${encodeURIComponent(tableKey)}/layouts/${id}`, { name });
  putMyLayouts(
    tableKey,
    (snapshot.myLayouts[tableKey] ?? []).map((l) => (l.id === id ? { ...l, name } : l)),
  );
}

/** Name this company's default — what the whole company inherits. An empty
 *  name clears it, so the picker goes back to naming it after the company. */
export async function renameCompanyDefault(tableKey: string, name: string): Promise<void> {
  await api.patch(`/api/table-layouts/${encodeURIComponent(tableKey)}/default`, { name });
  const cid = snapshot.activeCompanyId;
  if (cid == null) return;
  const key = String(cid);
  const names = { ...(snapshot.defaultNames[key] ?? {}) };
  if (name.trim()) names[tableKey] = name.trim();
  else delete names[tableKey];
  emit({ ...snapshot, defaultNames: { ...snapshot.defaultNames, [key]: names } });
}

export async function deleteNamedLayout(tableKey: string, id: number): Promise<void> {
  await api.del(`/api/table-layouts/${encodeURIComponent(tableKey)}/layouts/${id}`);
  putMyLayouts(
    tableKey,
    (snapshot.myLayouts[tableKey] ?? []).filter((l) => l.id !== id),
  );
}


/** Create or replace this company's shared layout for `name` (a preset id). */
export async function saveSharedLayout(
  tableKey: string,
  name: string,
  layout: StoredLayout,
): Promise<void> {
  await api.put(`/api/table-layouts/${encodeURIComponent(tableKey)}/shared`, { name, layout });
  const list = (snapshot.sharedLayouts[tableKey] ?? []).filter((l) => l.name !== name);
  emit({
    ...snapshot,
    sharedLayouts: { ...snapshot.sharedLayouts, [tableKey]: [...list, { id: 0, name, layout }] },
  });
}

/** Picker rows for team-published layouts (is_shared, not a code seed): a
 *  manager shared these company-wide, so every member gets them. A shared row
 *  whose name matches a seed id is that seed's override (folded into the seed
 *  row elsewhere), so it is skipped here. */
export function sharedPresetRows(
  sharedLayouts: Record<string, NamedLayout[] | undefined>,
  tableKey: string,
  seedIds: ReadonlySet<string>,
): Array<{
  id: string;
  label: string;
  hint: string;
  layout: StoredLayout;
  isDefault: boolean;
  fromServer: boolean;
  shared: boolean;
}> {
  return (sharedLayouts[tableKey] ?? [])
    .filter((l) => !seedIds.has(l.name))
    .map((l) => ({
      id: `shared:${l.name}`,
      label: l.name,
      hint: "Shared with team",
      layout: l.layout,
      isDefault: false,
      fromServer: true,
      shared: true,
    }));
}

/** Drop this company's shared layout for `name`, reverting to the code default. */
export async function deleteSharedLayout(tableKey: string, name: string): Promise<void> {
  await api.del(
    `/api/table-layouts/${encodeURIComponent(tableKey)}/shared/${encodeURIComponent(name)}`,
  );
  emit({
    ...snapshot,
    sharedLayouts: {
      ...snapshot.sharedLayouts,
      [tableKey]: (snapshot.sharedLayouts[tableKey] ?? []).filter((l) => l.name !== name),
    },
  });
}

/** The two team-sharing picker actions, as plain functions so the table keeps
 *  only the glue. `share` publishes a row's OWN columns under its own name (not
 *  what is on screen); `unshare` drops a team layout by its `shared:` id. */
export function makeLayoutShareActions(
  tableKey: string,
  presets: ReadonlyArray<{ id: string; label: string; layout?: StoredLayout; columns?: string[] }>,
  presetLayout: (p: { layout?: StoredLayout; columns?: string[] }) => StoredLayout,
): { share: (id: string) => Promise<void>; unshare: (id: string) => Promise<void> } {
  return {
    share: (id) => {
      const t = presets.find((p) => p.id === id);
      return t ? saveSharedLayout(tableKey, t.label, presetLayout(t)) : Promise.resolve();
    },
    unshare: (id) =>
      id.startsWith("shared:") ? deleteSharedLayout(tableKey, id.slice("shared:".length)) : Promise.resolve(),
  };
}

/** Save what is on screen as a NEW view: columns and filters together. Any
 *  signed-in user manages their own views (owner 2026-12-02). */
export async function createView(
  tableKey: string,
  name: string,
  layout: StoredLayout,
  filters: SavedViewFilters,
): Promise<NamedLayout> {
  const res = await api.post<{ view: NamedLayout }>(
    `/api/table-layouts/${encodeURIComponent(tableKey)}/views`,
    { name, layout, filters },
  );
  const created: NamedLayout = { id: Number(res.view.id), name: res.view.name, layout };
  emit({ ...snapshot, viewFilters: { ...snapshot.viewFilters, [created.id]: filters } });
  putMyLayouts(tableKey, [...(snapshot.myLayouts[tableKey] ?? []), created]);
  return created;
}

/** Overwrite a view. With filters, a columns-only layout becomes a full view;
 *  with null it stays columns-only (repairing an old layout). */
export async function updateView(
  tableKey: string,
  id: number,
  layout: StoredLayout,
  filters: SavedViewFilters | null,
): Promise<void> {
  await api.put(`/api/table-layouts/${encodeURIComponent(tableKey)}/views/${id}`, { layout, filters });
  const viewFilters = { ...snapshot.viewFilters };
  if (filters) viewFilters[id] = filters;
  else delete viewFilters[id];
  emit({ ...snapshot, viewFilters });
  putMyLayouts(
    tableKey,
    (snapshot.myLayouts[tableKey] ?? []).map((l) => (l.id === id ? { ...l, layout } : l)),
  );
}

export async function renameView(tableKey: string, id: number, name: string): Promise<void> {
  await api.patch(`/api/table-layouts/${encodeURIComponent(tableKey)}/views/${id}`, { name });
  putMyLayouts(
    tableKey,
    (snapshot.myLayouts[tableKey] ?? []).map((l) => (l.id === id ? { ...l, name } : l)),
  );
}

export async function deleteView(tableKey: string, id: number): Promise<void> {
  await api.del(`/api/table-layouts/${encodeURIComponent(tableKey)}/views/${id}`);
  const viewFilters = { ...snapshot.viewFilters };
  delete viewFilters[id];
  emit({ ...snapshot, viewFilters });
  putMyLayouts(
    tableKey,
    (snapshot.myLayouts[tableKey] ?? []).filter((l) => l.id !== id),
  );
}

/** Remember the view this user last opened on a table (null = none), so the
 *  board reopens on it. `layout` only seeds a live row that does not exist yet. */
export async function rememberActiveView(
  tableKey: string,
  ref: string | null,
  layout: StoredLayout,
): Promise<void> {
  const activeViews = { ...snapshot.activeViews };
  if (ref) activeViews[tableKey] = ref;
  else delete activeViews[tableKey];
  emit({ ...snapshot, activeViews });
  await api.put(`/api/table-layouts/${encodeURIComponent(tableKey)}/active-view`, { ref, layout });
}
