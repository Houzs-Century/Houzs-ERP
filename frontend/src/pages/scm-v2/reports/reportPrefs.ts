
import { followRange, isIsoDay } from '../../../lib/dateRangePresets';
import type { ReportRange } from '../reports-catalog';

const PINNED_KEY = 'fin-reports-rail-pinned';
const RANGE_KEY = 'fin-report-range';

export function readRailPinned(): boolean {
  try {
    return window.localStorage.getItem(PINNED_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeRailPinned(on: boolean): void {
  try {
    window.localStorage.setItem(PINNED_KEY, on ? '1' : '0');
  } catch { }
}

const CODES_KEY = 'fin-statement-codes';

/** Whether the statements print account codes before the names: off until this browser
 *  turns them on (owner 2026-11-27: 代码可以收起来，但要能有个按钮点开). */
export function readShowCodes(): boolean {
  try {
    return window.localStorage.getItem(CODES_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeShowCodes(on: boolean): void {
  try {
    window.localStorage.setItem(CODES_KEY, on ? '1' : '0');
  } catch { }
}

/** The last range picked on a report in this browser tab, or null. One that was
 *  "This month" on the day it was picked is this month today. */
export function readSavedRange(today: string): ReportRange | null {
  try {
    const v: unknown = JSON.parse(window.sessionStorage.getItem(RANGE_KEY) ?? 'null');
    if (v && typeof v === 'object') {
      const { from, to, day } = v as Record<string, unknown>;
      if (typeof from === 'string' && typeof to === 'string' && isIsoDay(from) && isIsoDay(to) && from <= to) {
        return (typeof day === 'string' && isIsoDay(day) ? followRange({ from, to }, day, today) : null) ?? { from, to };
      }
    }
  } catch { }
  return null;
}

export function saveRange(range: ReportRange, today: string): void {
  try {
    window.sessionStorage.setItem(RANGE_KEY, JSON.stringify({ ...range, day: today }));
  } catch { }
}

/** The statement column widths a person dragged, per view: the account
 *  column, Total, and every period column together (statementWidths). */
export type StatementWidths = Partial<Record<string, Partial<Record<'acc' | 'total' | 'period', number>>>>;

const WIDTHS_KEY = 'fin-reports-colw-v2';

export function readStatementWidths(): StatementWidths {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(WIDTHS_KEY) ?? 'null');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: StatementWidths = {};
    for (const [view, w] of Object.entries(v as Record<string, unknown>)) {
      if (!w || typeof w !== 'object') continue;
      const keep: Partial<Record<'acc' | 'total' | 'period', number>> = {};
      for (const g of ['acc', 'total', 'period'] as const) {
        const px = (w as Record<string, unknown>)[g];
        if (typeof px === 'number' && px > 0 && px < 2000) keep[g] = Math.round(px);
      }
      if (Object.keys(keep).length > 0) out[view] = keep;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeStatementWidths(all: StatementWidths): void {
  try {
    if (Object.keys(all).length === 0) window.localStorage.removeItem(WIDTHS_KEY);
    else window.localStorage.setItem(WIDTHS_KEY, JSON.stringify(all));
  } catch { }
}

const GRID_KEY = 'fin-grid-v1:';
export function readGridLayout(table: string): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(GRID_KEY + table) ?? 'null') as unknown;
  } catch {
    return null;
  }
}
export function writeGridLayout(table: string, layout: unknown): void {
  try {
    if (layout == null) window.localStorage.removeItem(GRID_KEY + table);
    else window.localStorage.setItem(GRID_KEY + table, JSON.stringify(layout));
  } catch { }
}
