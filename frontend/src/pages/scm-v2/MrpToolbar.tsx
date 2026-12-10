import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CalendarRange, ChevronDown, Search, SlidersHorizontal, Warehouse, X, MoreHorizontal } from 'lucide-react';
import type { DateBasis } from './mrp-model-pipeline';
import type { MrpWarehouse } from '../../vendor/scm/lib/mrp-queries';
import { DateField } from '../../vendor/scm/components/DateField';
import {
  DATE_BASES, DATE_PRESETS, activePreset, dateButtonLabel, groupWarehouses, presetRange, warehouseButtonLabel,
} from './mrp-toolbar-logic';

const ICON = { size: 14, strokeWidth: 1.75 } as const;

const TRIGGER =
  'inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-surface px-3 text-[13px] font-medium text-ink transition-colors hover:border-primary/40 hover:bg-primary-soft';
const TRIGGER_ON = 'border-primary/50 bg-primary-soft text-primary';
const PANEL =
  'absolute left-0 top-[calc(100%+6px)] z-40 flex max-w-[calc(100vw-2rem)] flex-col rounded-xl border border-border bg-surface shadow-lg';
const SECTION = 'text-[11px] font-semibold uppercase tracking-wider text-ink-muted';
const CHIP = 'h-8 rounded-full border px-3 text-[13px] transition-colors';
const CHIP_ON = 'border-primary bg-primary-soft font-semibold text-primary';
const CHIP_OFF = 'border-border bg-surface text-ink hover:border-primary/40';
const DONE = 'h-9 rounded-md bg-primary px-4 text-[13px] font-semibold text-white hover:opacity-90';

/** A trigger button with a panel that closes on an outside click or Escape. */
export function Popover({ label, icon, active, panelClassName, align, testId, children }: {
  label: ReactNode; icon: ReactNode; active: boolean; panelClassName: string; align: 'left' | 'right'; testId: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" className={`${TRIGGER} ${active || open ? TRIGGER_ON : ''}`} aria-expanded={open}
        aria-haspopup="dialog" data-testid={testId} onClick={() => setOpen((o) => !o)}>
        {icon}{label}<ChevronDown size={13} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && (
        <div role="dialog" className={`${PANEL} ${align === 'right' ? 'left-auto right-0' : ''} ${panelClassName}`} data-testid={`${testId}-panel`}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function DateFilter({ basis, from, to, today, onBasis, onRange }: {
  basis: DateBasis; from: string; to: string; today: string;
  onBasis: (b: DateBasis) => void; onRange: (from: string, to: string) => void;
}) {
  const preset = activePreset(from, to, today);
  return (
    <Popover testId="mrp-date-filter" align="left" active={Boolean(from || to)} panelClassName="w-[360px] gap-3 p-4"
      icon={<CalendarRange {...ICON} />} label={dateButtonLabel(basis, from, to, today)}>
      {(close) => (
        <>
          <span className={SECTION}>Which date</span>
          <div className="grid grid-cols-2 gap-1.5">
            {DATE_BASES.map((b) => (
              <button key={b.value} type="button" aria-pressed={basis === b.value} onClick={() => onBasis(b.value)}
                className={`h-9 rounded-md border px-3 text-left text-[13px] ${basis === b.value ? CHIP_ON : CHIP_OFF}`}>{b.label}</button>
            ))}
          </div>
          <span className={`${SECTION} mt-1`}>Range</span>
          <div className="flex flex-wrap gap-1.5">
            {DATE_PRESETS.map((p) => (
              <button key={p.key} type="button" aria-pressed={preset === p.key}
                onClick={() => { const r = presetRange(p.key, today); onRange(r.from, r.to); }}
                className={`${CHIP} ${preset === p.key ? CHIP_ON : CHIP_OFF}`}>{p.label}</button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">From
              <DateField value={from} onChange={(v) => onRange(v, to)} aria-label="From date" />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">To
              <DateField value={to} onChange={(v) => onRange(from, v)} aria-label="To date" />
            </label>
          </div>
          <div className="mt-1 flex items-center justify-between">
            <button type="button" className="text-[13px] font-medium text-primary hover:underline" onClick={() => onRange('', '')}>Clear</button>
            <button type="button" className={DONE} onClick={close}>Done</button>
          </div>
        </>
      )}
    </Popover>
  );
}

export function WarehouseFilter({ warehouses, selected, onChange }: {
  warehouses: readonly MrpWarehouse[]; selected: readonly string[]; onChange: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const on = new Set(selected);
  const groups = groupWarehouses(warehouses, query);
  const toggle = (id: string) => onChange(on.has(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <Popover testId="mrp-warehouse-filter" align="left" active={selected.length > 0} panelClassName="w-[420px] overflow-hidden"
      icon={<Warehouse {...ICON} />} label={`Warehouse: ${warehouseButtonLabel(selected, warehouses)}`}>
      {(close) => (
        <>
          <div className="flex flex-col gap-2.5 border-b border-border px-4 pb-3 pt-4">
            <label className="flex h-9 items-center gap-2 rounded-md border border-border px-3">
              <Search {...ICON} className="text-ink-muted" aria-hidden="true" />
              <input type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a location"
                aria-label="Search a location" className="flex-1 bg-transparent text-[13px] outline-none" />
            </label>
            <div className="flex min-h-[26px] flex-wrap items-center gap-1.5">
              {selected.length === 0 && <span className="text-[12px] text-ink-muted">All locations shown. Tick to narrow down.</span>}
              {selected.map((id) => (
                <button key={id} type="button" onClick={() => toggle(id)} aria-label={`Remove ${warehouses.find((w) => w.id === id)?.code ?? id}`}
                  className="inline-flex h-6 items-center gap-1 rounded-full bg-primary-soft pl-2.5 pr-1.5 text-[12px] font-semibold text-primary">
                  {warehouses.find((w) => w.id === id)?.code ?? id}<X size={12} aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
          <div className="flex max-h-[340px] flex-col overflow-auto px-2 pb-2">
            {groups.length === 0 && <p className="px-2 py-4 text-[13px] text-ink-muted">No location matches.</p>}
            {groups.map((g) => {
              const allOn = g.items.every((w) => on.has(w.id));
              return (
                <div key={g.title} className="flex flex-col pt-2.5">
                  <div className="flex items-center justify-between px-2 pb-1">
                    <span className={SECTION}>{g.title}</span>
                    <button type="button" className="text-[12px] font-semibold text-primary hover:underline"
                      onClick={() => onChange(allOn
                        ? selected.filter((id) => !g.items.some((w) => w.id === id))
                        : Array.from(new Set([...selected, ...g.items.map((w) => w.id)])))}>
                      {allOn ? 'Clear group' : 'Select group'}
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-0.5 sm:grid-cols-2">
                    {g.items.map((w) => (
                      <label key={w.id} className={`flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[13px] ${on.has(w.id) ? 'bg-primary-soft font-semibold text-primary' : 'text-ink hover:bg-surface-dim'}`}>
                        <input type="checkbox" checked={on.has(w.id)} onChange={() => toggle(w.id)} className="h-4 w-4 accent-primary" />
                        {w.code}
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between border-t border-border bg-surface-dim px-4 py-2.5">
            <button type="button" className="text-[13px] font-medium text-primary hover:underline" onClick={() => onChange([])}>Clear all</button>
            <button type="button" className={DONE} onClick={close}>
              Show {selected.length === 0 ? 'all locations' : `${selected.length} location${selected.length > 1 ? 's' : ''}`}
            </button>
          </div>
        </>
      )}
    </Popover>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <label className="flex h-9 w-full items-center gap-2 rounded-md border border-border bg-surface px-3 sm:w-[300px]">
      <Search {...ICON} className="shrink-0 text-ink-muted" aria-hidden="true" />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        aria-label="Search MRP rows" className="min-w-0 flex-1 bg-transparent text-[13px] outline-none" />
      {value && (
        <button type="button" onClick={() => onChange('')} aria-label="Clear search" className="text-ink-muted hover:text-ink"><X size={13} aria-hidden="true" /></button>
      )}
    </label>
  );
}

export function SegmentedToggle<V extends string>({ value, options, onChange, label }: {
  value: V; options: ReadonlyArray<{ value: V; label: string }>; onChange: (v: V) => void; label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex h-9 overflow-hidden rounded-md border border-border bg-surface">
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}
          className={`whitespace-nowrap px-3 text-[13px] ${value === o.value ? 'bg-primary font-semibold text-white' : 'text-ink hover:bg-primary-soft'}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function MoreFilters({ showUndated, onShowUndated, hideStockCheck, onHideStockCheck, stockCheckLines, onEditList, transferFromAll, onTransferFromAll }: {
  showUndated: boolean; onShowUndated: (v: boolean) => void;
  hideStockCheck: boolean; onHideStockCheck: (v: boolean) => void; stockCheckLines: number;
  onEditList: (() => void) | null;
  transferFromAll: boolean | null; onTransferFromAll: (all: boolean) => void;
}) {
  const count = (showUndated ? 1 : 0) + (hideStockCheck ? 1 : 0) + (transferFromAll ? 1 : 0);
  return (
    <Popover testId="mrp-more-filters" align="right" active={count > 0} panelClassName="w-[300px] gap-3 p-4"
      icon={<SlidersHorizontal {...ICON} />} label={`Filters${count > 0 ? ` · ${count}` : ''}`}>
      {(close) => (
        <>
          <label className="flex items-center gap-2.5 text-[13px]" title="Show SO lines that have no delivery date (not ready to order)">
            <input type="checkbox" checked={showUndated} onChange={(e) => onShowUndated(e.target.checked)} className="h-4 w-4 accent-primary" />
            Show no-date
          </label>
          <div className="flex flex-col gap-1">
            <label className="flex items-center gap-2.5 text-[13px]" title="Hide the orders under stock check (PO already received, goods being verified)">
              <input type="checkbox" checked={hideStockCheck} onChange={(e) => onHideStockCheck(e.target.checked)} className="h-4 w-4 accent-primary" />
              Hide stock-check orders ({stockCheckLines})
            </label>
            {onEditList && (
              <button type="button" className="ml-[26px] self-start text-[12px] font-medium text-primary hover:underline"
                onClick={() => { close(); onEditList(); }}>Edit list</button>
            )}
          </div>
          {transferFromAll !== null && (
            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] text-ink-secondary">Transfer sources</span>
              <SegmentedToggle label="Transfer from" value={transferFromAll ? 'all' : 'wh'}
                options={[{ value: 'wh', label: 'Warehouse only' }, { value: 'all', label: 'All locations' }]}
                onChange={(v) => onTransferFromAll(v === 'all')} />
            </div>
          )}
          <div className="flex justify-end">
            <button type="button" className={DONE} onClick={close}>Done</button>
          </div>
        </>
      )}
    </Popover>
  );
}

export type MenuItem = { label: string; onSelect: () => void; disabled: boolean };

export function MoreMenu({ items }: { items: readonly MenuItem[] }) {
  return (
    <Popover testId="mrp-more-menu" align="right" active={false} panelClassName="w-[220px] p-1.5"
      icon={<MoreHorizontal {...ICON} />} label="More">
      {(close) => items.map((it) => (
        <button key={it.label} type="button" disabled={it.disabled} onClick={() => { close(); it.onSelect(); }}
          className="h-9 rounded-md px-3 text-left text-[13px] text-ink hover:bg-primary-soft disabled:opacity-50">
          {it.label}
        </button>
      ))}
    </Popover>
  );
}

/** Dropdown under the table's Export button: this tab, or every tab as one workbook. */
export function ExportMenu({ open, onClose, tabLabel, rows, onTab, onAll }: {
  open: boolean; onClose: () => void; tabLabel: string; rows: number; onTab: () => void; onAll: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div ref={ref} role="menu" data-testid="mrp-export-menu"
      className="absolute right-0 top-[calc(100%+6px)] z-40 flex w-[250px] flex-col rounded-xl border border-border bg-surface p-1.5 shadow-lg">
      <button type="button" role="menuitem" onClick={() => { onClose(); onTab(); }} className="rounded-md px-3 py-2 text-left hover:bg-primary-soft">
        <span className="block text-[13px] font-semibold text-ink">This tab</span>
        <span className="block text-[12px] text-ink-muted">{tabLabel}, {rows} {rows === 1 ? 'row' : 'rows'} shown now</span>
      </button>
      <button type="button" role="menuitem" onClick={() => { onClose(); onAll(); }} className="rounded-md px-3 py-2 text-left hover:bg-primary-soft">
        <span className="block text-[13px] font-semibold text-ink">All tabs</span>
        <span className="block text-[12px] text-ink-muted">One Excel file, a sheet per tab</span>
      </button>
    </div>
  );
}
