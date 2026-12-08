import type { ReactNode } from 'react';
import { buildVariantSummary, orderLineIdentity } from '@2990s/shared';
import type { Column } from '../../components/DataTable';

/**
 * Column builders for the six consignment line tables, so every one renders
 * through the shared DataTable (column picker, saved layouts, export) with the
 * same cells as the SO / PO line tables.
 */
export type LineIdentity = {
  code: string | null | undefined;
  description?: string | null;
  group?: string | null;
  variants?: unknown;
  description2?: string | null;
  remark?: string | null;
};

const muted = <span className="text-ink-muted">—</span>;

export function itemColumn<T>(of: (row: T) => LineIdentity): Column<T> {
  return {
    key: 'item',
    label: 'Item',
    alwaysVisible: true,
    getValue: (r) => of(r).code ?? '',
    render: (r) => {
      const l = of(r);
      const variant = buildVariantSummary(l.group ?? 'others', (l.variants ?? null) as Record<string, unknown> | null)
        || (l.description2 ?? '').trim();
      const { primary, secondary } = orderLineIdentity({ code: l.code, description: l.description, variant });
      const remark = (l.remark ?? '').trim();
      return (
        <div className="min-w-0">
          <div className="truncate text-[13px] font-semibold text-ink">{primary || '—'}</div>
          {secondary && <div className="mt-0.5 truncate font-mono text-[11px] text-ink-secondary">{secondary}</div>}
          {remark && <div className="mt-1 whitespace-pre-wrap break-words text-[11.5px] italic leading-snug text-ink-secondary">{remark}</div>}
        </div>
      );
    },
  };
}

export function remarkColumn<T>(of: (row: T) => string | null | undefined): Column<T> {
  return {
    key: 'remark',
    label: 'Remark',
    width: '220px',
    defaultHidden: true,
    getValue: (r) => (of(r) ?? '').trim(),
    render: (r) => {
      const v = (of(r) ?? '').trim();
      return v ? <span className="whitespace-pre-wrap break-words text-[12px] text-ink-secondary">{v}</span> : muted;
    },
  };
}

export function textColumn<T>(key: string, label: string, of: (row: T) => string | null | undefined, opts: { width?: string; hidden?: boolean } = {}): Column<T> {
  return {
    key, label, width: opts.width, defaultHidden: opts.hidden,
    getValue: (r) => of(r) ?? '',
    render: (r) => { const v = of(r); return v ? <span className="text-[12px] text-ink-secondary">{v}</span> : muted; },
  };
}

export function qtyColumn<T>(key: string, label: string, of: (row: T) => number | null | undefined): Column<T> {
  return {
    key, label, width: '84px', align: 'right',
    getValue: (r) => Number(of(r) ?? 0),
    render: (r) => <span className="font-money text-[13px] text-ink">{Number(of(r) ?? 0)}</span>,
  };
}

export function moneyColumn<T>(key: string, label: string, of: (row: T) => number | null | undefined, fmt: (sen: number) => string, opts: { dashWhenZero?: boolean; strong?: boolean } = {}): Column<T> {
  return {
    key, label, width: '112px', align: 'right',
    getValue: (r) => Number(of(r) ?? 0) / 100,
    render: (r) => {
      const sen = Number(of(r) ?? 0);
      if (opts.dashWhenZero && sen <= 0) return muted;
      return <span className={opts.strong ? 'font-money text-[13px] font-semibold text-ink' : 'font-money text-[13px] text-ink-secondary'}>{fmt(sen)}</span>;
    },
  };
}

export function customColumn<T>(key: string, label: string, render: (row: T) => ReactNode, opts: { width?: string; align?: 'left' | 'right'; value?: (row: T) => string | number | null } = {}): Column<T> {
  return { key, label, width: opts.width, align: opts.align, getValue: opts.value, render };
}
