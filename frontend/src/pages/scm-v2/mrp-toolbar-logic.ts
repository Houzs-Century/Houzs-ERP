import { addDays, monthEnd, monthStart } from '../../lib/dateRangePresets';
import type { DateBasis } from './mrp-model-pipeline';
import type { MrpWarehouse } from '../../vendor/scm/lib/mrp-queries';

export type DatePresetKey = 'any' | 'last7' | 'next7' | 'next30' | 'thisMonth' | 'overdue';

export const DATE_PRESETS: ReadonlyArray<{ key: DatePresetKey; label: string }> = [
  { key: 'any', label: 'Any' },
  { key: 'last7', label: 'Last 7 days' },
  { key: 'next7', label: 'Next 7 days' },
  { key: 'next30', label: 'Next 30 days' },
  { key: 'thisMonth', label: 'This month' },
  { key: 'overdue', label: 'Overdue' },
];

export const DATE_BASES: ReadonlyArray<{ value: DateBasis; label: string }> = [
  { value: 'delivery', label: 'Delivery date' },
  { value: 'processing', label: 'Processing date' },
  { value: 'soDate', label: 'SO date' },
  { value: 'orderBy', label: 'Order-by date' },
];

/** The From/To window a quick preset stands for, counted from `today` (YYYY-MM-DD). */
export function presetRange(key: DatePresetKey, today: string): { from: string; to: string } {
  switch (key) {
    case 'last7': return { from: addDays(today, -6), to: today };
    case 'next7': return { from: today, to: addDays(today, 6) };
    case 'next30': return { from: today, to: addDays(today, 29) };
    case 'thisMonth': return { from: monthStart(today), to: monthEnd(today) };
    case 'overdue': return { from: '', to: addDays(today, -1) };
    case 'any': return { from: '', to: '' };
  }
}

/** Which preset the current window equals, or null for a hand-typed range. */
export function activePreset(from: string, to: string, today: string): DatePresetKey | null {
  for (const p of DATE_PRESETS) {
    const r = presetRange(p.key, today);
    if (r.from === from && r.to === to) return p.key;
  }
  return null;
}

export const basisLabel = (b: DateBasis): string => DATE_BASES.find((x) => x.value === b)?.label ?? 'Delivery date';

/** Button text for the date filter, e.g. "SO date: 2026-12-01 to 2026-12-31". */
export function dateButtonLabel(basis: DateBasis, from: string, to: string, today: string): string {
  const preset = activePreset(from, to, today);
  const range = preset ? DATE_PRESETS.find((p) => p.key === preset)!.label : `${from || '...'} to ${to || '...'}`;
  return `${basisLabel(basis)}: ${range}`;
}

export type WarehouseGroup = { title: string; items: MrpWarehouse[] };

const groupOf = (w: MrpWarehouse): number => {
  const name = `${w.code} ${w.name}`.toUpperCase();
  if (name.includes('SERVICE')) return 2;
  if (name.includes('DISPLAY') || name.includes('SHOWROOM')) return 1;
  return 0;
};

const GROUP_TITLES = ['Warehouses', 'Showrooms and display', 'Service'];

/** Locations split into Warehouses / Showrooms and display / Service, narrowed by `query`. */
export function groupWarehouses(warehouses: readonly MrpWarehouse[], query: string): WarehouseGroup[] {
  const q = query.trim().toLowerCase();
  const hit = (w: MrpWarehouse) => !q || w.code.toLowerCase().includes(q) || w.name.toLowerCase().includes(q);
  const sorted = [...warehouses].sort((a, b) => a.code.localeCompare(b.code));
  return GROUP_TITLES
    .map((title, i) => ({ title, items: sorted.filter((w) => groupOf(w) === i && hit(w)) }))
    .filter((g) => g.items.length > 0);
}

/** The server is always asked for every warehouse; picks narrow on screen, so a tick never reloads the plan. */
export const serverWarehouseId = (_ids: readonly string[]): string => 'all';

export function warehouseButtonLabel(ids: readonly string[], warehouses: readonly MrpWarehouse[]): string {
  if (ids.length === 0) return 'All';
  if (ids.length === 1) return warehouses.find((w) => w.id === ids[0])?.code ?? '1 selected';
  return `${ids.length} selected`;
}

/** Comma list in the URL (`?wh=a,b`); empty means every location. */
export const parseWarehouseParam = (raw: string | null): string[] =>
  (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
