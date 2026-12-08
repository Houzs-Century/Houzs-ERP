import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { AlertTriangle, Check, MoreHorizontal, Plus, X } from "lucide-react";
import { useViewHandle } from "./viewHandleStore";
import {
  createView,
  deleteSharedLayout,
  deleteView,
  getTableLayoutsSnapshot,
  rememberActiveView,
  renameView,
  saveSharedLayout,
  subscribeTableLayouts,
  updateView,
  type SavedViewFilters,
} from "../lib/tableLayouts";
import { canRepairView, checkView, diffView, reopenRememberedView, type BoardShape, type ViewOption, type ViewState } from "../lib/savedViews";
import { serviceConfirm } from "../vendor/scm/lib/dialog-service";
import { writeFailedAs } from "../vendor/scm/lib/mutation-error";

/** The page's own filters (tabs, chips) that a view saves beside the table's.
 *  `values` holds only filters that are set; `options` is null while loading.
 *  `linked` = the page filters the page was opened with from a link, null when
 *  it was opened without any. */
export interface ViewsPageFilters {
  values: Record<string, string>;
  labels: Record<string, string>;
  options: Record<string, ReadonlyMap<string, string> | null>;
  apply: (values: Record<string, string>) => void;
  linked: Readonly<Record<string, string>> | null;
}

const openedThisLoad = new Set<string>();
const activeByTable = new Map<string, string | null>();

export function __resetViewsBarForTest(): void {
  openedThisLoad.clear();
  activeByTable.clear();
}

const chipBase =
  "inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[12px] font-semibold transition-colors duration-150";

function Chip({
  tone,
  onClick,
  children,
  title,
}: {
  tone: "on" | "off" | "broken" | "brokenOn" | "add";
  onClick: () => void;
  children: ReactNode;
  title: string | null;
}) {
  const toneClass = {
    on: "border-primary bg-primary text-white",
    off: "border-border bg-surface text-ink-secondary hover:bg-primary-soft hover:text-primary",
    broken: "border-err/60 bg-err/10 text-err hover:bg-err/15",
    brokenOn: "border-err bg-err/15 text-err ring-1 ring-err",
    add: "border-dashed border-border-strong bg-transparent text-ink-muted hover:text-primary",
  }[tone];
  return (
    <button type="button" className={`${chipBase} ${toneClass}`} onClick={onClick} title={title ?? undefined}>
      {children}
    </button>
  );
}

function NameInput({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: string;
  submitLabel: string;
  onSubmit: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    void onSubmit(trimmed).finally(() => setBusy(false));
  };
  return (
    <span className="inline-flex items-center gap-1.5">
      <input
        autoFocus
        aria-label="View name"
        className="h-[30px] w-[200px] rounded-md border border-primary bg-surface px-2.5 text-[12px] text-ink outline-none"
        placeholder="Name this view"
        value={name}
        maxLength={60}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
          if (e.key === "Escape") onCancel();
        }}
      />
      <button
        type="button"
        className="inline-flex h-[30px] items-center gap-1 rounded-md bg-primary px-3 text-[12px] font-semibold text-white disabled:opacity-50"
        disabled={!name.trim() || busy}
        onClick={submit}
      >
        <Check size={14} strokeWidth={2} />
        {submitLabel}
      </button>
      <button type="button" className="h-[30px] px-2 text-[12px] text-ink-muted hover:text-ink" onClick={onCancel}>
        Cancel
      </button>
    </span>
  );
}

const sameRef = (a: string | null, b: string | null) => a === b;

const menuItem = "block w-full whitespace-nowrap px-3 py-1.5 text-left text-[12px] text-ink hover:bg-primary-soft";

/**
 * Saved views (owner 2026-12-02): a row of the user's own views above a board.
 * A view holds columns plus filters; the active one is solid, a changed one
 * shows what changed with Update / Save as new / Revert, and a view the board
 * can no longer show opens a repair panel instead of half-applying.
 */
export function ViewsBar({ table: boardKey, page }: { table: string; page: ViewsPageFilters }) {
  const handle = useViewHandle(boardKey);
  const store = useSyncExternalStore(subscribeTableLayouts, getTableLayoutsSnapshot, getTableLayoutsSnapshot);
  const tableKey = handle?.tableKey ?? null;
  const [activeRef, setActiveRefState] = useState<string | null>(() =>
    tableKey ? activeByTable.get(tableKey) ?? null : null,
  );
  const [repairRef, setRepairRef] = useState<string | null>(null);
  const [naming, setNaming] = useState<{ mode: "new" } | { mode: "rename"; id: number; name: string } | null>(null);
  const [menuRef, setMenuRef] = useState<string | null>(null);

  const layouts = handle?.layouts;
  const views = useMemo<ViewOption[]>(
    () =>
      (layouts ?? []).map((l) => ({
        ...l,
        filters: l.ownId !== null ? store.viewFilters[l.ownId] ?? null : null,
      })),
    [layouts, store.viewFilters],
  );

  const optionsReady = Object.values(page.options).every((o) => o !== null);
  const shape = useMemo<BoardShape>(
    () => ({
      columns: handle?.columns ?? new Map(),
      movable: handle?.movable ?? [],
      pageLabels: page.labels,
      pageValues: Object.fromEntries(
        Object.entries(page.options).filter((e): e is [string, ReadonlyMap<string, string>] => e[1] !== null),
      ),
    }),
    [handle?.columns, handle?.movable, page.labels, page.options],
  );

  const current = useMemo<ViewState | null>(
    () =>
      handle
        ? { ...handle.state, filters: { ...handle.state.filters, page: page.values } }
        : null,
    [handle, page.values],
  );

  const checks = useMemo(() => new Map(views.map((v) => [v.ref, checkView(v, shape)])), [views, shape]);
  const canManageLayouts = store.canManageLayouts;
  const needsRepair = (v: ViewOption) =>
    (checks.get(v.ref)?.problems.length ?? 0) > 0 && canRepairView(v, canManageLayouts);
  const canSaveRepair = (v: ViewOption) => v.canUpdate || (v.sharedName !== null && canManageLayouts);
  const canDelete = (v: ViewOption) => v.ownId !== null || (v.sharedName !== null && canManageLayouts && !v.builtIn);
  const active = views.find((v) => v.ref === activeRef) ?? null;
  const repairing = views.find((v) => v.ref === repairRef) ?? null;
  const changes = active && current && !repairing ? diffView(active, current, shape) : [];

  const setActive = (ref: string | null, remember: boolean) => {
    setActiveRefState(ref);
    if (!tableKey) return;
    activeByTable.set(tableKey, ref);
    if (remember && current) {
      rememberActiveView(tableKey, ref, current.layout).catch(writeFailedAs("Could not remember your last view"));
    }
  };

  const applyView = (view: ViewOption, filters: SavedViewFilters | null, layout = view.layout) => {
    if (!handle) return;
    handle.apply({ layout, filters });
    if (filters) page.apply(filters.page);
  };

  const open = (view: ViewOption, remember: boolean) => {
    setMenuRef(null);
    setNaming(null);
    const check = checks.get(view.ref) ?? checkView(view, shape);
    if (check.problems.length > 0 && canRepairView(view, canManageLayouts)) {
      setRepairRef(view.ref);
      setActive(view.ref, remember);
      return;
    }
    setRepairRef(null);
    if (check.problems.length > 0) {
      applyView(view, view.filters ? check.repaired.filters : null, check.repaired.layout);
    } else {
      applyView(view, view.filters);
    }
    setActive(view.ref, remember);
  };

  useEffect(() => {
    if (!tableKey || !store.ready || !handle || !optionsReady || openedThisLoad.has(tableKey)) return;
    openedThisLoad.add(tableKey);
    const ref = activeByTable.get(tableKey) ?? store.activeViews[tableKey] ?? null;
    const view = views.find((v) => v.ref === ref);
    if (view && reopenRememberedView(view, page.linked)) open(view, false);
  });

  if (!handle || !tableKey || !current) return null;

  const saveNew = async (name: string) => {
    try {
      const created = await createView(tableKey, name, current.layout, current.filters);
      setNaming(null);
      setRepairRef(null);
      setActive(`saved:${created.id}`, true);
    } catch (err) {
      writeFailedAs("The view was not saved")(err);
    }
  };

  const rename = async (id: number, name: string) => {
    try {
      await renameView(views.find((v) => v.ownId === id)?.tableKey ?? tableKey, id, name);
      setNaming(null);
    } catch (err) {
      writeFailedAs("The view was not renamed")(err);
    }
  };

  const update = async (view: ViewOption) => {
    setMenuRef(null);
    if (view.ownId === null || !view.canUpdate) return;
    try {
      await updateView(view.tableKey, view.ownId, current.layout, current.filters);
    } catch (err) {
      writeFailedAs("The view was not updated")(err);
    }
  };

  const remove = async (view: ViewOption) => {
    setMenuRef(null);
    if (!canDelete(view)) return;
    const ownId = view.ownId;
    const sharedName = view.sharedName;
    const ok = await serviceConfirm({
      title: `Delete the view "${view.name}"?`,
      body:
        ownId === null
          ? "This team view is removed for everyone in the company. The board and its orders are not changed."
          : "Only this saved view is removed. The board and its orders are not changed.",
      confirmLabel: "Delete view",
      danger: true,
    });
    if (!ok) return;
    try {
      if (ownId !== null) await deleteView(view.tableKey, ownId);
      else if (sharedName !== null) await deleteSharedLayout(view.tableKey, sharedName);
      if (sameRef(activeRef, view.ref)) setActive(null, true);
      if (sameRef(repairRef, view.ref)) setRepairRef(null);
    } catch (err) {
      writeFailedAs("The view was not deleted")(err);
    }
  };

  const keepTheRest = async (view: ViewOption) => {
    if (!canSaveRepair(view)) return;
    const repaired = checkView(view, shape).repaired;
    const filters = view.filters ? repaired.filters : null;
    try {
      if (view.ownId !== null && view.canUpdate) {
        await updateView(view.tableKey, view.ownId, repaired.layout, filters);
      } else if (view.sharedName !== null) {
        await saveSharedLayout(view.tableKey, view.sharedName, repaired.layout);
      }
      setRepairRef(null);
      applyView(view, filters, repaired.layout);
    } catch (err) {
      writeFailedAs("The view was not saved")(err);
    }
  };

  const repair = repairing ? checks.get(repairing.ref) ?? null : null;
  const pageProblem = repair?.problems.some((p) => p.kind === "filter" && p.key in page.labels) ?? false;

  return (
    <div className="space-y-2" data-testid="views-bar">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[10px] font-bold uppercase tracking-wider text-ink-muted">My views</span>
        {views.map((v) => {
          const broken = needsRepair(v);
          const isActive = v.ref === activeRef;
          const dirty = isActive && changes.length > 0;
          if (naming?.mode === "rename" && v.ownId === naming.id) {
            return (
              <NameInput
                key={v.ref}
                initial={naming.name}
                submitLabel="Rename"
                onSubmit={(name) => rename(naming.id, name)}
                onCancel={() => setNaming(null)}
              />
            );
          }
          return (
            <span key={v.ref} className="relative inline-flex">
              <Chip
                tone={broken ? (isActive ? "brokenOn" : "broken") : isActive ? "on" : "off"}
                onClick={() => (isActive ? setMenuRef(menuRef === v.ref ? null : v.ref) : open(v, true))}
                title={broken ? "This view needs attention: the board changed since it was saved" : v.filters ? null : "Columns only: opening it keeps your current filters"}
              >
                {broken && <AlertTriangle size={13} strokeWidth={2} />}
                {v.name}
                {dirty && <span aria-label="changed">*</span>}
                {isActive && <MoreHorizontal size={14} strokeWidth={2} aria-label="View options" />}
              </Chip>
              {menuRef === v.ref && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setMenuRef(null)} />
                  <div className="absolute left-0 top-[34px] z-50 min-w-[160px] rounded-md border border-border bg-surface py-1 shadow-lg">
                    {v.canUpdate && (
                      <button type="button" className={menuItem} onClick={() => void update(v)}>
                        Save current columns and filters
                      </button>
                    )}
                    <button
                      type="button"
                      className={menuItem}
                      onClick={() => {
                        setMenuRef(null);
                        setNaming({ mode: "new" });
                      }}
                    >
                      Save as new view
                    </button>
                    {v.ownId !== null && (
                      <button
                        type="button"
                        className={menuItem}
                        onClick={() => {
                          setMenuRef(null);
                          if (v.ownId !== null) setNaming({ mode: "rename", id: v.ownId, name: v.name });
                        }}
                      >
                        Rename
                      </button>
                    )}
                    {v.ownId !== null && (
                      <button
                        type="button"
                        className="block w-full whitespace-nowrap px-3 py-1.5 text-left text-[12px] text-err hover:bg-err/10"
                        onClick={() => void remove(v)}
                      >
                        Delete view
                      </button>
                    )}
                  </div>
                </>
              )}
            </span>
          );
        })}
        {naming?.mode === "new" ? (
          <NameInput initial="" submitLabel="Save view" onSubmit={saveNew} onCancel={() => setNaming(null)} />
        ) : (
          <Chip tone="add" onClick={() => setNaming({ mode: "new" })} title="Save the columns and filters on screen as a view">
            <Plus size={13} strokeWidth={2} />
            Save as view
          </Chip>
        )}
      </div>

      {active && changes.length > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#f1d899] bg-[#fdf3dc] px-3 py-1.5 text-[12px] text-[#7a5410]"
          data-testid="views-changed"
        >
          <span>
            <strong>Changed from &quot;{active.name}&quot;:</strong>{" "}
            {changes.map((c) => `${c.label} ${c.from} → ${c.to}`).join(" · ")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            {active.canUpdate && (
              <button
                type="button"
                className="h-[28px] rounded-md bg-primary px-3 text-[11px] font-semibold text-white"
                onClick={() => void update(active)}
              >
                Update view
              </button>
            )}
            <button
              type="button"
              className="h-[28px] rounded-md border border-border bg-surface px-3 text-[11px] font-semibold text-ink"
              onClick={() => setNaming({ mode: "new" })}
            >
              Save as new view
            </button>
            <button
              type="button"
              className="h-[28px] px-2 text-[11px] font-semibold text-[#7a5410] hover:underline"
              onClick={() => open(active, false)}
            >
              Revert
            </button>
          </span>
        </div>
      )}

      {repairing && repair && (
        <div className="rounded-lg border border-err/40 bg-err/5 px-4 py-3" data-testid="views-repair">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[14px] font-bold text-err">
                &quot;{repairing.name}&quot; can&apos;t open exactly as saved
              </div>
              <div className="text-[12px] text-ink-secondary">
                {repairing.builtIn
                  ? "The board changed since this view was last saved for the team. Check what is missing, then keep the rest."
                  : "The board changed since you saved this view. Check what is missing, then keep the rest or delete the view."}
              </div>
            </div>
            <button
              type="button"
              aria-label="Close"
              className="text-ink-muted hover:text-ink"
              onClick={() => {
                setRepairRef(null);
                setActive(null, true);
              }}
            >
              <X size={16} />
            </button>
          </div>
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            <div className="rounded-md border border-err/40 bg-surface px-3 py-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-err">
                No longer on this board ({repair.problems.length})
              </div>
              <ul className="mt-1 space-y-0.5 text-[12px] text-ink">
                {repair.problems.map((p) => (
                  <li key={`${p.kind}:${p.key}`}>
                    <X size={12} className="mr-1 inline text-err" />
                    {p.text}
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-md border border-border bg-surface px-3 py-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-primary-ink">Will be kept</div>
              <ul className="mt-1 space-y-0.5 text-[12px] text-ink">
                {repair.kept.length === 0 && <li className="text-ink-muted">Nothing else in this view</li>}
                {repair.kept.map((k) => (
                  <li key={k}>
                    <Check size={12} className="mr-1 inline text-primary" />
                    {k}
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            {pageProblem ? (
              <span className="rounded bg-[#fdf3dc] px-2 py-1 text-[11px] font-semibold text-[#7a5410]">
                A filter becomes All, so the list may be longer than before.
              </span>
            ) : (
              <span />
            )}
            <span className="inline-flex items-center gap-2">
              {canSaveRepair(repairing) && (
                <button
                  type="button"
                  className="h-[30px] rounded-md bg-primary px-3 text-[12px] font-semibold text-white"
                  onClick={() => void keepTheRest(repairing)}
                >
                  Keep the rest &amp; save
                </button>
              )}
              {canDelete(repairing) && (
                <button
                  type="button"
                  className="h-[30px] rounded-md border border-err bg-surface px-3 text-[12px] font-semibold text-err"
                  onClick={() => void remove(repairing)}
                >
                  Delete view
                </button>
              )}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
