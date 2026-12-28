import { useMemo, useState, type CSSProperties, type MouseEvent } from "react";
import { ChevronDown, ChevronRight, MoreHorizontal } from "lucide-react";
import { cn } from "../lib/utils";
import { isBlankCell, phoneCardOf, type PhoneCard } from "../lib/phoneCard";
import { MobileVirtualList } from "../mobile/MobileVirtualList";
import { DataTableCardDetails } from "./DataTableCardDetails";
import { TableLoadError } from "./TableLoadError";
import type { Column, DataTableProps } from "./dataTableTypes";

type MenuItems = ReturnType<NonNullable<DataTableProps<unknown>["contextMenu"]>>;

const OWN_PRESS = "button, a, input, select, textarea, label, [role=button], [role=menuitem]";
const pressedAControl = (e: MouseEvent<HTMLElement>): boolean => {
  const hit = (e.target as Element).closest(OWN_PRESS);
  return hit !== null && hit !== e.currentTarget;
};

export function DataTablePhoneCards<T>({
  rows,
  columns,
  allColumns,
  mobileCard,
  getRowKey,
  getRowClassName,
  getRowStyle,
  loading,
  error,
  emptyContent,
  onRowClick,
  onRowDoubleClick,
  selection,
  contextMenu,
  onMenu,
  expandable,
  expansionId,
  expandedIds,
  onToggleExpand,
  footerTotals,
}: {
  rows: T[] | null;
  columns: Column<T>[];
  allColumns: Column<T>[];
  mobileCard: DataTableProps<T>["mobileCard"];
  getRowKey: (row: T) => string | number;
  getRowClassName: DataTableProps<T>["getRowClassName"];
  getRowStyle: DataTableProps<T>["getRowStyle"];
  loading: boolean;
  error: string | null | undefined;
  emptyContent: React.ReactNode;
  onRowClick: DataTableProps<T>["onRowClick"];
  onRowDoubleClick: DataTableProps<T>["onRowDoubleClick"];
  selection: DataTableProps<T>["selection"];
  contextMenu: DataTableProps<T>["contextMenu"];
  onMenu: (at: { x: number; y: number; items: MenuItems }) => void;
  expandable: DataTableProps<T>["expandable"];
  expansionId: (row: T) => string;
  expandedIds: Set<string>;
  onToggleExpand: (id: string) => void;
  footerTotals: { rows: T[]; picked: boolean } | null;
}) {
  const card = useMemo(
    () => phoneCardOf(columns, mobileCard ?? null, allColumns),
    [columns, allColumns, mobileCard],
  );
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const estimateHeight = 60 + (card.sub ? 20 : 0) + card.facts.length * 22 + 45;
  const open = onRowClick ?? onRowDoubleClick;
  const tickable = selection && rows
    ? rows.map((r) => String(getRowKey(r))).filter((k) => !selection.isDisabled?.(k))
    : [];
  const allTicked = tickable.length > 0 && tickable.every((k) => selection!.selectedIds.has(k));

  if (loading) {
    return (
      <>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="rounded-lg border border-border bg-surface p-3 shadow-stone">
            <div className="mb-2 h-4 w-2/3 animate-pulse rounded bg-bg/80" />
            <div className="space-y-1.5">
              <div className="h-3 w-full animate-pulse rounded bg-bg/60" />
              <div className="h-3 w-5/6 animate-pulse rounded bg-bg/60" />
            </div>
          </div>
        ))}
      </>
    );
  }
  if (error) {
    return (
      <div className="rounded-lg border border-err/40 bg-err/5 p-4 text-center text-sm text-err">
        <TableLoadError error={String(error)} />
      </div>
    );
  }
  if (!rows) return null;
  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-surface px-4 py-12 text-center text-sm text-ink-muted">
        {emptyContent}
      </div>
    );
  }

  const totalled = columns.filter((c) => c.total);
  return (
    <>
      {selection && tickable.length > 0 && (
        <label className="flex min-h-[44px] items-center gap-3 rounded-lg border border-border bg-surface px-3 text-[13px] font-semibold text-ink">
          <input
            type="checkbox"
            checked={allTicked}
            onChange={() => selection.onToggleAll(tickable, allTicked)}
            className="h-5 w-5 accent-primary"
          />
          Tick all rows
        </label>
      )}
      <MobileVirtualList
        items={rows}
        getKey={getRowKey}
        estimateHeight={estimateHeight}
        gap={8}
        ariaLabel={`${rows.length} loaded records. Only visible records are mounted; scroll to browse this loaded set.`}
        renderItem={(row) => {
          const id = String(getRowKey(row));
          const ticked = selection?.selectedIds.has(id) ?? false;
          const locked = selection?.isDisabled?.(id) ?? false;
          const press = open ? () => open(row) : selection && !locked ? () => selection.onToggle(id) : undefined;
          const items = contextMenu?.(row) ?? [];
          return (
            <PhoneRow
              row={row}
              card={card}
              estimateHeight={estimateHeight}
              className={getRowClassName?.(row)}
              style={getRowStyle?.(row)}
              press={press}
              opens={Boolean(open)}
              tick={selection ? { ticked, locked, label: selection.rowLabel?.(row) ?? "Select row", toggle: () => selection.onToggle(id) } : null}
              onMenu={items.length ? (x, y) => onMenu({ x, y, items }) : null}
              allOpen={opened.has(id)}
              onAll={() => setOpened((was) => {
                const next = new Set(was);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })}
            >
              {expandable && expansionId(row) && (
                <DataTableCardDetails
                  row={row}
                  expandable={expandable}
                  columns={columns}
                  open={expandedIds.has(expansionId(row))}
                  onToggle={() => onToggleExpand(expansionId(row))}
                />
              )}
            </PhoneRow>
          );
        }}
      />
      {footerTotals && totalled.length > 0 && (
        <dl data-phone-totals="" className="rounded-lg border-2 border-border bg-surface-dim p-3 text-[13px]">
          <div className="mb-1 font-semibold text-ink">
            {footerTotals.picked ? "Ticked" : "Total"} · {footerTotals.rows.length} row{footerTotals.rows.length === 1 ? "" : "s"}
          </div>
          {totalled.map((c) => (
            <div key={c.key} className="flex justify-between gap-3">
              <dt className="text-ink-muted">{c.label}</dt>
              <dd className="font-semibold tabular-nums text-ink">{c.total!(footerTotals.rows)}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

function PhoneRow<T>({
  row,
  card,
  estimateHeight,
  className,
  style,
  press,
  opens,
  tick,
  onMenu,
  allOpen,
  onAll,
  children,
}: {
  row: T;
  card: PhoneCard<Column<T>>;
  estimateHeight: number;
  className: string | undefined;
  style: CSSProperties | undefined;
  press: (() => void) | undefined;
  opens: boolean;
  tick: { ticked: boolean; locked: boolean; label: string; toggle: () => void } | null;
  onMenu: ((x: number, y: number) => void) | null;
  allOpen: boolean;
  onAll: () => void;
  children: React.ReactNode;
}) {
  const cell = (c: Column<T> | undefined) => {
    if (!c) return null;
    const node = c.render(row);
    return isBlankCell(node) ? null : { c, node };
  };
  const filled = (list: Column<T>[]) => list.flatMap((c) => cell(c) ?? []);
  const title = cell(card.title);
  const sub = cell(card.sub);
  const state = cell(card.state);
  const facts = filled(card.facts);
  const rest = filled(card.rest);
  const actions = filled(card.actions);
  const lead = card.lead?.render(row);

  const fact = ({ c, node }: { c: Column<T>; node: React.ReactNode }) => (
    <div key={c.key} className="contents">
      {c.label && (
        <dt className="min-w-0 self-start text-[12px] leading-[18px] text-ink-muted [overflow-wrap:anywhere]">{c.label}</dt>
      )}
      <dd className={cn("min-w-0 break-words text-left font-medium text-ink", !c.label && "col-span-2", c.align === "right" && "font-semibold tabular-nums", c.className)}>
        {node}
      </dd>
    </div>
  );

  return (
    <div
      data-mobile-card=""
      style={{ contentVisibility: "auto", containIntrinsicSize: `auto ${estimateHeight}px`, ...style }}
      onClick={press ? (e) => { if (!pressedAControl(e)) press(); } : undefined}
      role={press ? "button" : undefined}
      tabIndex={press ? 0 : undefined}
      onKeyDown={press ? (e) => {
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        press();
      } : undefined}
      className={cn(
        "relative overflow-hidden rounded-lg border border-border shadow-stone transition-colors",
        !(className && /(^|\s)!?bg-/.test(className)) && "bg-surface",
        press && "cursor-pointer active:bg-primary/15",
        tick?.ticked && "bg-primary/10",
        className,
      )}
    >
      <div className="p-3">
        <div className="flex items-start gap-2">
          {tick && (
            <label className="-m-2 flex h-11 w-11 shrink-0 items-center justify-center" onClick={(e) => e.stopPropagation()}>
              <input
                type="checkbox"
                aria-label={tick.label}
                checked={tick.ticked}
                disabled={tick.locked}
                onChange={tick.toggle}
                className="h-5 w-5 accent-primary disabled:opacity-40"
              />
            </label>
          )}
          {!tick && lead != null && (
            <div className="shrink-0 [&_input]:h-5 [&_input]:w-5" onClick={(e) => e.stopPropagation()}>{lead}</div>
          )}
          <div className="min-w-0 flex-1 break-words font-display text-[14.5px] font-extrabold leading-snug tracking-tight text-ink">
            {title?.node}
          </div>
          {state && <div className="max-w-[45%] shrink-0 text-right text-[12px]">{state.node}</div>}
          {opens && <ChevronRight size={14} className="mt-1 shrink-0 text-ink-muted" aria-hidden />}
        </div>
        {sub && <div className="mt-0.5 break-words text-[13px] text-ink-secondary">{sub.node}</div>}
        {facts.length > 0 && (
          <dl className="mt-2 grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] gap-x-3 gap-y-1 border-t border-border-subtle pt-2 text-[13px]">
            {facts.map(fact)}
          </dl>
        )}
        {allOpen && rest.length > 0 && (
          <dl className="mt-1 grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
            {rest.map(fact)}
          </dl>
        )}
        {actions.length > 0 && (
          <div className={cn(
            "mt-2 flex flex-wrap items-center justify-end gap-2 [&_a]:min-h-[44px] [&_button]:min-h-[44px] [&_button]:min-w-[44px]",
            onMenu && "[&_button[aria-label^='More_for']]:hidden [&_button[aria-label$='_menu']]:hidden",
          )}>
            {actions.map(({ c, node }) => <div key={c.key}>{node}</div>)}
          </div>
        )}
      </div>
      {(rest.length > 0 || onMenu) && (
        <div className="flex items-stretch border-t border-border-subtle" onClick={(e) => e.stopPropagation()}>
          {rest.length > 0 ? (
            <button
              type="button"
              aria-expanded={allOpen}
              onClick={onAll}
              className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 text-[13px] font-semibold text-primary"
            >
              <ChevronDown size={15} className={cn("transition-transform", allOpen && "rotate-180")} aria-hidden />
              {allOpen ? "Show less" : "Show all details"}
            </button>
          ) : <div className="flex-1" />}
          {onMenu && (
            <button
              type="button"
              aria-label="More actions"
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                onMenu(box.right, box.bottom);
              }}
              className="flex min-h-[44px] min-w-[44px] items-center justify-center border-l border-border-subtle text-ink-muted"
            >
              <MoreHorizontal size={18} aria-hidden />
            </button>
          )}
        </div>
      )}
      {children}
    </div>
  );
}
