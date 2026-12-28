
import { useEffect, useMemo, useState } from 'react';
import { canViewScmCosting } from "../../auth/salesAccess";
import type { JSX, ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, Search, X, ExternalLink, Edit3, Undo2, RotateCcw } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { Button as DrawerButton } from '../../components/Button';
import { Badge } from '../../components/Badge';
import { ResizableDetailDrawer } from '../../components/ResizableDetailDrawer';
import { ConsignmentSoAction } from '../../vendor/scm/components/ConsignmentSoAction';
import { consignmentSoMenuItems, linkedSoPath, soFromConsignmentPath } from '../../lib/consignmentToSo';
import { statusFor as doStatusFor } from './do-list-status';
import { cn } from '../../lib/utils';
import { DataGridCompat, type GridColumn } from '../../components/DataGridCompat';
import { useConfirm } from '../../vendor/scm/components/ConfirmDialog';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { formatPhone } from '@2990s/shared/phone';
import { buildVariantSummary, fmtDateOrDash, fmtQty, fmtSen } from '@2990s/shared';
import {
  useConsignmentNotesPaged, fetchConsignmentNotesExportRows, useUpdateConsignmentNoteStatus, useConsignmentNoteDetail,
} from '../../vendor/scm/lib/consignment-note-queries';
import { SearchProgress } from '../../components/SearchProgress';
import { ListPager } from '../../components/ListPager';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import { serverConditionCols } from '../../components/dataTableConditionFilters';
import { useServerColumnFunnels } from '../../hooks/useServerColumnFunnels';
import { useDebouncedSearchTerm, useSearchResultTransition } from '../../hooks/useServerSearch';
import { useStaff } from '../../vendor/scm/lib/admin-queries';
import { useAuth } from '../../auth/AuthContext';
import { BrandingPill, badgeFor } from '../../vendor/scm/lib/category-badges';
import styles from './MfgSalesOrdersList.module.css';
import soDetailStyles from './SalesOrderDetail.module.css';
import { cancelledDocNoClass, cancelledRowClass } from '../../lib/scm';
import { PageHeader } from '../../components/Layout';
import { OnLoanCard } from '../../vendor/scm/components/OnLoanCard';
import { onLoanByNote, useOnLoan } from '../../vendor/scm/lib/on-loan-queries';
import { StatCard } from '../../components/StatCard';
import { FilterPills } from '../../components/FilterPills';
import { myStateLabel } from '../../vendor/scm/lib/canonical-state';

type CnRow = {
  id: string;
  do_number: string;
  consignment_so_doc_no?: string | null;
  linked_so_doc_nos?: string[] | null;
  do_date: string;
  expected_delivery_at: string | null;
  customer_delivery_date: string | null;
  debtor_code: string | null;
  debtor_name: string;
  salesperson_id: string | null;
  sales_location: string | null;
  ref: string | null;
  customer_so_no: string | null;
  branding: string | null;
  venue: string | null;
  phone: string | null;
  email: string | null;
  customer_type: string | null;
  building_type: string | null;
  address1: string | null;
  address2: string | null;
  customer_state: string | null;
  customer_country: string | null;
  city: string | null;
  postcode: string | null;
  driver_name: string | null;
  vehicle: string | null;
  local_total_sen: number;
  mattress_sofa_sen?: number;
  bedframe_sen?: number;
  accessories_sen?: number;
  others_sen?: number;
  total_cost_sen?: number;
  total_margin_sen?: number;
  status: string;
  currency: string;
  note: string | null;
  line_count?: number;
};

const STATUS_CLASS: Record<string, string> = {
  LOADED:      soDetailStyles.statusConfirmed ?? '',
  DISPATCHED:  soDetailStyles.statusShipped ?? '',
  IN_TRANSIT:  soDetailStyles.statusInProd ?? '',
  SIGNED:      soDetailStyles.statusReady ?? '',
  DELIVERED:   soDetailStyles.statusDelivered ?? '',
  INVOICED:    soDetailStyles.statusInvoiced ?? '',
  RETURNED:    soDetailStyles.statusReturned ?? '',
  CANCELLED:   soDetailStyles.statusCancelled ?? '',
};
const STATUS_LABEL: Record<string, string> = {
  LOADED:     'Confirmed',
  DISPATCHED: 'Loaded',
  IN_TRANSIT: 'In Transit',
  SIGNED:     'Signed',
  DELIVERED:  'Delivered',
  INVOICED:   'Invoiced',
  RETURNED:   'Returned',
  CANCELLED:  'Cancelled',
};
const STATUS_CHIPS = ['all', 'DISPATCHED', 'DELIVERED', 'CANCELLED'] as const;

const StatusPill = ({ status }: { status: string }) => (
  <span className={`${soDetailStyles.statusPill} ${STATUS_CLASS[status] ?? ''}`}>
    {STATUS_LABEL[status] ?? status.replace(/_/g, ' ')}
  </span>
);

const deriveBranding = (r: CnRow): string => r.branding ?? '';

type CnItem = {
  id: string;
  item_code: string | null;
  item_group: string | null;
  description: string | null;
  variants: Record<string, unknown> | null;
  uom: string | null;
  qty: number | null;
  unit_price_sen: number | null;
  unit_cost_sen: number | null;
  line_cost_sen: number | null;
  line_margin_sen: number | null;
  line_total_sen: number | null;
};

const CategoryPill = ({ group }: { group: string | null | undefined }) => {
  const spec = badgeFor(group);
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', padding: '1px 8px', borderRadius: 999,
      background: spec.bg, color: spec.fg, fontFamily: 'var(--font-button)', fontSize: 'var(--fs-10)',
      fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', lineHeight: 1.4, whiteSpace: 'nowrap',
    }}>
      {spec.label}
    </span>
  );
};

const cnLineTotalOf = (it: CnItem): number => Number(it.line_total_sen ?? 0);
const cnLineCostOf = (it: CnItem): number =>
  it.line_cost_sen != null
    ? Number(it.line_cost_sen)
    : Number(it.qty ?? 0) * Number(it.unit_cost_sen ?? 0);
const cnLineMarginOf = (it: CnItem): number =>
  it.line_margin_sen != null
    ? Number(it.line_margin_sen)
    : cnLineTotalOf(it) - cnLineCostOf(it);

const buildCnDrilldownColumns = (canFinance: boolean): GridColumn<CnItem>[] => [
  {
    key: 'group', label: 'Group', width: 90, groupable: true,
    accessor: (it) => <CategoryPill group={it.item_group} />,
    searchValue: (it) => it.item_group ?? '',
    groupValue: (it) => it.item_group ?? '(none)',
    sortFn: (a, b) => (a.item_group ?? '').localeCompare(b.item_group ?? ''),
  },
  {
    key: 'item_code', label: 'Item Code', width: 130,
    accessor: (it) => <span style={{ fontWeight: 700, color: 'var(--hz-c-primary)' }}>{it.item_code ?? '—'}</span>,
    searchValue: (it) => it.item_code ?? '',
    sortFn: (a, b) => (a.item_code ?? '').localeCompare(b.item_code ?? ''),
  },
  {
    key: 'description', label: 'Description', width: 240, minWidth: 180,
    accessor: (it) => {
      const manual = (it.description ?? '').trim();
      if (manual) return <div>{manual}</div>;
      const summary = buildVariantSummary(it.item_group, it.variants);
      return summary ? <div>{summary}</div> : '—';
    },
    searchValue: (it) => `${it.description ?? ''} ${buildVariantSummary(it.item_group, it.variants)}`.trim(),
  },
  {
    key: 'description2', label: 'Description 2', width: 220, minWidth: 160,
    accessor: (it) => {
      const summary = buildVariantSummary(it.item_group, it.variants);
      return summary ? <div>{summary}</div> : <span style={{ color: 'var(--fg-muted)' }}>—</span>;
    },
    searchValue: (it) => buildVariantSummary(it.item_group, it.variants),
  },
  {
    key: 'uom', label: 'UOM', width: 70,
    accessor: (it) => it.uom || 'UNIT',
    searchValue: (it) => it.uom || 'UNIT',
  },
  {
    key: 'qty', label: 'Qty', width: 60, align: 'right',
    accessor: (it) => fmtQty(it.qty ?? 0),
    exportValue: (it) => Number(it.qty ?? 0),
    searchValue: (it) => String(it.qty ?? 0),
    sortFn: (a, b) => Number(a.qty ?? 0) - Number(b.qty ?? 0),
  },
  {
    key: 'unit_price', label: 'Unit Price', width: 100, align: 'right',
    accessor: (it) => fmtSen(Number(it.unit_price_sen ?? 0)),
    exportValue: (it) => Number(it.unit_price_sen ?? 0) / 100,
    exportFormat: 'rate',
    searchValue: (it) => String(it.unit_price_sen ?? 0),
    sortFn: (a, b) => Number(a.unit_price_sen ?? 0) - Number(b.unit_price_sen ?? 0),
  },
  {
    key: 'total', label: 'Total', width: 100, align: 'right',
    accessor: (it) => <span style={{ fontWeight: 700, color: 'var(--hz-c-primary)' }}>{fmtSen(cnLineTotalOf(it))}</span>,
    exportValue: (it) => cnLineTotalOf(it) / 100,
    exportFormat: 'money',
    searchValue: (it) => String(cnLineTotalOf(it)),
    sortFn: (a, b) => cnLineTotalOf(a) - cnLineTotalOf(b),
  },
  ...(canFinance
    ? ([
        {
          key: 'unit_cost', label: 'Unit Cost', width: 100, align: 'right',
          accessor: (it) => fmtSen(Number(it.unit_cost_sen ?? 0)),
          exportValue: (it) => Number(it.unit_cost_sen ?? 0) / 100,
          exportFormat: 'rate',
          searchValue: (it) => String(it.unit_cost_sen ?? 0),
          sortFn: (a, b) => Number(a.unit_cost_sen ?? 0) - Number(b.unit_cost_sen ?? 0),
        },
        {
          key: 'line_cost', label: 'Line Cost', width: 100, align: 'right',
          accessor: (it) => fmtSen(cnLineCostOf(it)),
          exportValue: (it) => cnLineCostOf(it) / 100,
          exportFormat: 'money',
          searchValue: (it) => String(cnLineCostOf(it)),
          sortFn: (a, b) => cnLineCostOf(a) - cnLineCostOf(b),
        },
        {
          key: 'margin', label: 'Margin', width: 100, align: 'right',
          accessor: (it) => {
            const m = cnLineMarginOf(it);
            const c = m > 0 ? 'var(--c-secondary-a, #2F5D4F)' : m < 0 ? 'var(--c-festive-b, #B8331F)' : 'var(--fg-muted)';
            return <span style={{ color: c, fontWeight: 600 }}>{fmtSen(m)}</span>;
          },
          exportValue: (it) => cnLineMarginOf(it) / 100,
          exportFormat: 'money',
          searchValue: (it) => String(cnLineMarginOf(it)),
          sortFn: (a, b) => cnLineMarginOf(a) - cnLineMarginOf(b),
        },
      ] as GridColumn<CnItem>[])
    : []),
];

const ExpandedCnLines = ({ id, canFinance }: { id: string; canFinance: boolean }) => {
  const q = useConsignmentNoteDetail(id);
  if (q.isLoading) {
    return <div style={{ padding: '8px 12px', fontSize: 'var(--fs-11)', color: 'var(--fg-muted)' }}>Loading lines…</div>;
  }
  if (q.error) {
    return (
      <div style={{ padding: '8px 12px', fontSize: 'var(--fs-11)', color: 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))' }}>
        Failed to load lines: {q.error instanceof Error ? q.error.message : String(q.error)}
      </div>
    );
  }
  const items = (q.data?.items ?? []) as CnItem[];
  if (items.length === 0) {
    return <div style={{ padding: '8px 12px', fontSize: 'var(--fs-11)', color: 'var(--fg-muted)' }}>No line items.</div>;
  }
  let totalSen = 0, costSen = 0;
  for (const it of items) {
    totalSen += cnLineTotalOf(it);
    costSen  += Number(it.line_cost_sen ?? 0);
  }
  const marginSen = totalSen - costSen;
  const marginColor = marginSen > 0 ? 'var(--c-secondary-a, #2F5D4F)'
    : marginSen < 0 ? 'var(--c-festive-b, #B8331F)' : 'var(--fg-muted)';

  const columns = buildCnDrilldownColumns(canFinance);

  return (
    <div style={{ padding: 'var(--space-2) var(--space-3) var(--space-2) 40px', background: 'var(--c-cream)' }}>
      <DataGridCompat<CnItem>
        rows={items}
        columns={columns}
        storageKey="cn-drilldown-grid.v1"
        rowKey={(it) => it.id}
        embedded
        groupBanner={false}
      />
      <div style={{
        display: 'flex', gap: 'var(--space-4)', justifyContent: 'flex-end',
        alignItems: 'baseline', padding: '8px 8px 2px',
        fontSize: 'var(--fs-11)', fontVariantNumeric: 'tabular-nums', color: 'var(--fg-muted)',
      }}>
        <span style={{
          fontFamily: 'var(--font-button)', fontSize: 'var(--fs-10)',
          letterSpacing: '0.06em', textTransform: 'uppercase',
        }}>Subtotal</span>
        <span>Total <strong style={{ color: 'var(--hz-c-primary)' }}>{fmtSen(totalSen)}</strong></span>
        {canFinance && <span>Line Cost <strong style={{ color: 'var(--c-ink)' }}>{fmtSen(costSen)}</strong></span>}
        {canFinance && <span>Margin <strong style={{ color: marginColor }}>{fmtSen(marginSen)}</strong></span>}
      </div>
    </div>
  );
};

function ConsignmentNoteDrawer({
  row,
  canFinance,
  salespersonName,
  onClose,
  onOpenFull,
  onEdit,
  onCreateReturn,
  onCancel,
  onReopen,
  onTransferToSo,
  onOpenSo,
}: {
  row: CnRow | null;
  canFinance: boolean;
  salespersonName: string;
  onClose: () => void;
  onOpenFull: () => void;
  onEdit: () => void;
  onCreateReturn: () => void;
  onCancel: () => void;
  onReopen: () => void;
  onTransferToSo: () => void;
  onOpenSo: (soDocNo: string) => void;
}) {
  const detailQ = useConsignmentNoteDetail(row?.id ?? null);
  const items = (detailQ.data?.items as CnItem[] | undefined) ?? [];
  const open = Boolean(row);
  const tone = row ? doStatusFor(row.status).tone : 'neutral';
  const statusLabel = row ? (STATUS_LABEL[row.status] || row.status.replace(/_/g, ' ')) : '';
  const isCancelled = row?.status === 'CANCELLED';

  const subtotalSen = items.length > 0
    ? items.reduce((sum, l) => sum + cnLineTotalOf(l), 0)
    : row?.local_total_sen ?? 0;
  const brand = row ? deriveBranding(row) : '';

  return (
    <ResizableDetailDrawer
      open={open}
      onClose={onClose}
      ariaLabel={row ? `Consignment note ${row.do_number}` : 'Consignment note details'}
    >
      {row && (
        <>
          <div className="flex h-[60px] shrink-0 items-center gap-3 bg-sidebar px-5 text-sidebar-ink">
            <button
              type="button"
              onClick={onClose}
              className="text-sidebar-ink-muted hover:text-sidebar-ink"
              aria-label="Close details"
            >
              <X size={18} />
            </button>
            <div className="min-w-0 flex-1">
              <div className="font-mono text-[14px] font-bold tracking-wide">{row.do_number}</div>
              <div className="mt-0.5 text-[11px] text-sidebar-ink-muted">Consignment Note</div>
            </div>
            <button
              type="button"
              onClick={onOpenFull}
              className="inline-flex items-center gap-1.5 rounded-md border border-accent-bright/40 px-2.5 py-1.5 text-[11.5px] font-semibold text-accent-bright hover:bg-accent-bright/10"
            >
              <span className="max-sm:sr-only">Open full page</span> <ExternalLink size={12} />
            </button>
            <Badge tone={tone} variant="solid" size="xs">{statusLabel}</Badge>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-5">
            <div className="text-[19px] font-bold text-ink">{row.debtor_name || '—'}</div>
            <div className="mt-1.5 flex items-center gap-2.5">
              {brand ? <BrandingPill branding={brand} /> : null}
              <span className="text-[12.5px] text-ink-muted">Issued {fmtDateOrDash(row.do_date)}</span>
            </div>

            <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border border-border bg-surface-2 px-4 py-4">
              <DrawerMeta k="Consignment Order" v={row.consignment_so_doc_no || '—'} mono />
              <DrawerMeta k="Ref No." v={row.customer_so_no ?? row.ref ?? '—'} mono />
              <DrawerMeta k="Note date" v={fmtDateOrDash(row.do_date)} />
              <DrawerMeta k="Expected at" v={fmtDateOrDash(row.expected_delivery_at)} />
              <DrawerMeta k="Delivery date" v={fmtDateOrDash(row.customer_delivery_date)} />
              <DrawerMeta k="Location" v={row.sales_location || '—'} />
              <DrawerMeta k="Driver" v={row.driver_name || '—'} />
              <DrawerMeta k="Vehicle" v={row.vehicle || '—'} />
              <DrawerMeta k="Salesperson" v={salespersonName} />
              <DrawerMeta k="Venue" v={row.venue || '—'} />
            </dl>

            <DrawerSection>Consignee &amp; delivery</DrawerSection>
            <div className="overflow-hidden rounded-lg border border-border bg-surface">
              <div className="flex items-center gap-3 border-b border-border-subtle px-4 py-3.5">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[13px] font-bold text-accent-ink">
                  {(row.debtor_name || 'C').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join('') || 'C'}
                </span>
                <div className="min-w-0">
                  <div className="text-[14px] font-bold text-ink">{row.debtor_name}</div>
                  {row.debtor_code && (
                    <div className="mt-0.5 font-mono text-[11.5px] text-ink-muted">{row.debtor_code}</div>
                  )}
                </div>
              </div>
              <DrawerKV k="Phone" v={formatPhone(row.phone) || '—'} />
              <DrawerKV k="Email" v={row.email || '—'} />
              <DrawerKV
                k="Address"
                v={[row.address1, row.address2, row.city, row.postcode, row.customer_state].filter(Boolean).join(', ') || '—'}
              />
              {row.note ? <DrawerKV k="Note" v={row.note} /> : null}
            </div>

            <DrawerSection>Line items</DrawerSection>
            <div className="overflow-hidden rounded-lg border border-border">
              <div className="grid grid-cols-[minmax(0,1fr)_40px_92px] gap-2 border-b border-border-subtle bg-surface-2 px-4 py-2 font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">
                <span>Item</span>
                <span className="text-right">Qty</span>
                <span className="text-right">Amount</span>
              </div>
              {detailQ.isLoading && (
                <div className="px-4 py-8 text-center text-[12px] text-ink-muted">Loading lines…</div>
              )}
              {detailQ.isError && (
                <div className="px-4 py-8 text-center text-[12px] text-err">
                  {detailQ.error instanceof Error ? detailQ.error.message : 'Failed to load lines'}
                </div>
              )}
              {!detailQ.isLoading && !detailQ.isError && items.length === 0 && (
                <div className="px-4 py-8 text-center text-[12px] text-ink-muted">No lines</div>
              )}
              {items.map((l) => {
                const manual = (l.description ?? '').trim();
                const summary = buildVariantSummary(l.item_group, l.variants);
                return (
                  <div
                    key={l.id}
                    className="grid grid-cols-[minmax(0,1fr)_40px_92px] items-start gap-2 border-b border-border-subtle px-4 py-3 last:border-b-0"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <CategoryPill group={l.item_group} />
                        <span className="text-[12.5px] font-medium leading-snug text-ink">{l.item_code || '—'}</span>
                      </div>
                      {(manual || summary) && (
                        <div className="mt-0.5 text-[11.5px] leading-snug text-ink-secondary">{manual || summary}</div>
                      )}
                    </div>
                    <span className="text-right font-money text-[12.5px] text-ink-secondary">{fmtQty(Number(l.qty ?? 0))}</span>
                    <span className="text-right font-money text-[12.5px] font-semibold text-ink">{fmtSen(cnLineTotalOf(l))}</span>
                  </div>
                );
              })}
            </div>

            <div className="mt-4 rounded-lg border border-border bg-surface px-5 py-4">
              <DrawerTotal k="Goods value" v={fmtSen(subtotalSen)} strong />
              {canFinance && row.total_cost_sen != null ? (
                <DrawerTotal k="Cost" v={fmtSen(row.total_cost_sen)} />
              ) : null}
              {canFinance && row.total_margin_sen != null ? (
                <DrawerTotal k="Margin" v={fmtSen(row.total_margin_sen)} tone={row.total_margin_sen < 0 ? 'error' : 'success'} />
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 border-t border-border bg-surface px-5 py-2">
            <ConsignmentSoAction kind="cn" docKey={row.id} status={row.status} onTransfer={onTransferToSo} onOpenSo={onOpenSo} />
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border bg-surface px-5 py-3">
            <DrawerButton variant="ghost" icon={<Edit3 size={14} />} onClick={onEdit}>Edit</DrawerButton>
            {!isCancelled && (
              <DrawerButton variant="ghost" className="text-err" onClick={onCancel}>Cancel Note</DrawerButton>
            )}
            <div className="flex-1" />
            {isCancelled ? (
              <DrawerButton variant="primary" icon={<RotateCcw size={14} />} onClick={onReopen}>Reopen</DrawerButton>
            ) : (
              <DrawerButton variant="primary" icon={<Undo2 size={14} />} onClick={onCreateReturn}>Create Consignment Return</DrawerButton>
            )}
          </div>
        </>
      )}
    </ResizableDetailDrawer>
  );
}

function DrawerMeta({ k, v, mono }: { k: string; v: ReactNode; mono?: boolean }) {
  return (
    <div>
      <dt className="font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">{k}</dt>
      <dd className={cn('mt-0.5 text-[13px] font-semibold text-ink', mono && 'font-mono')}>{v}</dd>
    </div>
  );
}

function DrawerSection({ children }: { children: ReactNode }) {
  return (
    <div className="mb-2.5 mt-6 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">{children}</div>
  );
}

function DrawerKV({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex items-start gap-3 border-b border-border-subtle px-4 py-2.5 last:border-b-0">
      <span className="w-20 shrink-0 font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">{k}</span>
      <span className="flex-1 text-[13px] font-semibold leading-relaxed text-ink">{v}</span>
    </div>
  );
}

function DrawerTotal({ k, v, strong, tone }: { k: string; v: string; strong?: boolean; tone?: 'success' | 'error' }) {
  return (
    <div className={cn('flex items-center justify-between py-1.5', strong && 'border-b border-border-subtle pb-2.5 mb-1')}>
      <span className={cn('text-[12px] text-ink-muted', strong && 'text-[13px] font-semibold text-ink')}>{k}</span>
      <span className={cn(
        'font-money text-[13px] font-semibold',
        strong && 'text-[15px] font-bold text-ink',
        tone === 'success' && 'text-synced',
        tone === 'error' && 'text-err',
      )}>{v}</span>
    </div>
  );
}

const STORAGE_KEY = 'pr-g.cn-list.layout.v1';

export const ConsignmentNotes = () => {
  const navigate = useNavigate();
  const askConfirm = useConfirm();
  const notify = useNotify();
  const [searchParams, setSearchParams] = useSearchParams();
  const statusChip = searchParams.get('status') ?? 'all';
  const { user } = useAuth();
  const canFinance = canViewScmCosting(user);

  const [pageSize, setPageSize] = useLocalStorage<number>('scm:perpage:consignment-notes', 50);
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const { requestTerm: debouncedSearch } = useDebouncedSearchTerm(search);

  useEffect(() => { setPage(0); }, [statusChip, debouncedSearch]);
  const { serverFunnels, onColFiltersChange } = useServerColumnFunnels((cf) => ({ cols: serverConditionCols(cf, []) }), () => setPage(0));

  const { data, isLoading, isFetching, isPlaceholderData, error } = useConsignmentNotesPaged({
    page,
    pageSize: pageSize,
    status: statusChip === 'all' ? undefined : statusChip,
    q: debouncedSearch.trim() || undefined,
    cols: serverFunnels.cols,
  });
  const searchTransition = useSearchResultTransition({
    inputTerm: search,
    requestTerm: debouncedSearch,
    isFetching,
    isPlaceholderData,
    hasData: data !== undefined,
    hasError: Boolean(error),
  });
  const listLoading = isLoading || searchTransition.isSearching;

  const exportLines = {
    fetchRows: () => fetchConsignmentNotesExportRows<CnRow>({
      status: statusChip === 'all' ? undefined : statusChip,
      q: debouncedSearch.trim() || undefined,
      cols: serverFunnels.cols,
    }),
    linesOf: () => [],
    sheetName: 'Consignment Notes',
    onError: (e: Error) => {
      void notify({ title: 'Export failed', body: e.message || 'The export could not be completed.', tone: 'error' });
    },
  };
  const rows = useMemo<CnRow[]>(() => (data?.deliveryOrders ?? []) as CnRow[], [data]);
  const total = data?.total ?? 0;

  const setStatusChip = (s: string) => {
    const next = new URLSearchParams(searchParams);
    if (s === 'all') next.delete('status'); else next.set('status', s);
    setSearchParams(next, { replace: true });
  };

  const [sel, setSel] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<CnRow | null>(null);
  useEffect(() => { setSel(new Set()); }, [page, statusChip, debouncedSearch]);

  const kpis = useMemo(() => {
    const agg = data?.aggregates;
    if (agg) return { revenue: agg.revenueSen, cost: agg.costSen ?? 0, margin: agg.marginSen ?? 0, fullSet: true };
    let revenue = 0, cost = 0, margin = 0;
    for (const r of rows) {
      revenue += r.local_total_sen ?? 0;
      cost += r.total_cost_sen ?? 0;
      margin += r.total_margin_sen ?? 0;
    }
    return { revenue, cost, margin, fullSet: false };
  }, [data?.aggregates, rows]);

  const staffQ = useStaff();
  const staffById = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of (staffQ.data ?? [])) if (s.id) m.set(s.id, s.name ?? s.staffCode ?? s.id);
    return m;
  }, [staffQ.data]);
  const onLoanQ = useOnLoan(null);
  const onLoan = useMemo(() => onLoanByNote(onLoanQ.data?.rows ?? []), [onLoanQ.data]);
  const COLUMNS = useMemo(() => buildColumns(staffById, canFinance, onLoan), [staffById, canFinance, onLoan]);

  const updateStatus = useUpdateConsignmentNoteStatus();

  const onNew = () => navigate('/scm/consignment-notes/new');
  const openDetail = (row: CnRow, edit = false) =>
    navigate(`/scm/consignment-notes/${row.id}${edit ? '?edit=1' : ''}`);

  const doCancel = async (row: CnRow) => {
    if (!(await askConfirm({
      title: `Cancel consignment note ${row.do_number}?`,
      body: 'This sets status = CANCELLED.',
      confirmLabel: 'Cancel note',
      danger: true,
    }))) return;
    updateStatus.mutate({ id: row.id, status: 'CANCELLED' },
      {
        onSuccess: () => setSelected(null),
        onError: (e) => notify({ title: 'Failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' }),
      });
  };

  const doReopen = async (row: CnRow) => {
    if (!(await askConfirm({
      title: `Reopen ${row.do_number} back to LOADED?`,
      confirmLabel: 'Reopen',
    }))) return;
    updateStatus.mutate({ id: row.id, status: 'LOADED' },
      {
        onSuccess: () => setSelected(null),
        onError: (e) => notify({ title: 'Failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' }),
      });
  };

  const openSo = (no: string) => navigate(linkedSoPath(no));
  const createReturn = (row: CnRow) =>
    navigate(`/scm/consignment-returns/new?fromConsignmentNote=${encodeURIComponent(row.id)}`);

  /* KPI tiles are the shared <StatCard/> now (owner 2026-07-26). */

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Supply Chain"
        title="Consignment Notes"
        actions={
          <div style={{ display: 'inline-flex', gap: 'var(--space-2)' }}>
            <Button variant="primary" size="sm" onClick={onNew}>
              <Plus size={14} strokeWidth={1.75} />
              <span>New Consignment Note</span>
            </Button>
          </div>
        }
      />

      {error && !isLoading && (
        <div className={styles.bannerWarn}>
          <strong>Failed to load.</strong>{' '}
          {error instanceof Error ? error.message : 'Something went wrong.'}
        </div>
      )}

      <OnLoanCard noteId={null} />

      {/* SO StatCard family (owner 2026-07-26). Cost / Margin cards stay CUT
          for a non-finance viewer (off, not hidden — no card, no RM 0.00);
          the server also omits costSen / marginSen for such a caller. */}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard pending={isLoading} label="Total Notes" value={fmtQty(total)} subtitle="All matching notes" rail="bg-primary" active />
        <StatCard pending={isLoading} label="Revenue" value={fmtSen(kpis.revenue)} subtitle="All matching notes" rail="bg-accent" />
        {canFinance && (
          <StatCard pending={isLoading} label="Cost" value={fmtSen(kpis.cost)} subtitle="Cost of goods" rail="bg-accent-bright" />
        )}
        {canFinance && (
          <StatCard
            pending={isLoading}
            label="Margin"
            value={fmtSen(kpis.margin)}
            subtitle="Revenue − cost"
            tone={kpis.margin > 0 ? 'success' : kpis.margin < 0 ? 'error' : 'default'}
            rail={kpis.margin > 0 ? 'bg-synced' : kpis.margin < 0 ? 'bg-err' : 'bg-border-strong'}
          />
        )}
      </div>

      {/* Status chips + page-level search. Both drive the SERVER query (the
          DataGrid's own search is hidden via `hideSearch` so it can't silently
          filter just the loaded page). SO composition (owner 2026-07-25):
          chips on their own row, the search on the NEXT row at the LEFT -
          not squeezed to the right of the chips. */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-start' }}>
        {/* The SO strip's own FilterPills slab (owner 2026-07-26). */}
        <FilterPills
          options={STATUS_CHIPS.map((s) => ({ value: s as string, label: s === 'all' ? 'All' : STATUS_LABEL[s] ?? s }))}
          value={statusChip}
          onChange={(v) => setStatusChip(v)}
        />
        <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
          <Search size={14} strokeWidth={1.75} style={{ position: 'absolute', left: 10, color: 'var(--fg-muted)' }} />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search note no / customer…"
            style={{
              height: 32, padding: '0 12px 0 30px', width: 288,
              borderRadius: 6, border: '1px solid var(--hz-c-border)',
              background: 'var(--hz-c-surface)', color: 'var(--c-ink)', fontSize: 12,
            }}
          />
          <SearchProgress active={searchTransition.isSearching} className="ml-2" />
        </div>
      </div>

      <DataGridCompat<CnRow>
        rows={searchTransition.resultsAreStale ? [] : rows}
        columns={COLUMNS}
        storageKey={STORAGE_KEY}
        exportName="Consignment Notes"
        exportLines={exportLines}
        onColFiltersChange={onColFiltersChange}
        searchPlaceholder="Search note no, customer, reference…"
        rowKey={(r) => r.id}
        getRowClassName={(r) => cancelledRowClass(r.status)}
        selectable={{
          selectedKeys: sel,
          onToggle: (k) => setSel((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n; }),
          onToggleAll: (keys, allSel) => setSel((p) => {
            const n = new Set(p);
            if (allSel) { for (const k of keys) n.delete(k); } else { for (const k of keys) n.add(k); }
            return n;
          }),
        }}
        hideSearch
        groupBanner={false}
        onRowClick={(r) => setSelected(r)}
        onRowDoubleClick={(r) => openDetail(r)}
        rowStyle={(r) => r.status === 'CANCELLED' ? { opacity: 0.55, filter: 'grayscale(0.6)' } : undefined}
        isLoading={listLoading}
        emptyMessage='No consignment notes yet — click "New Consignment Note" to start.'
        expandable={{
          renderExpansion: (row) => <ExpandedCnLines id={row.id} canFinance={canFinance} />,
          rowExpansionKey: (row) => row.id,
        }}
        contextMenu={(row) => {
          const status = row.status;
          const items: Array<{ label?: string; onClick?: () => void; danger?: boolean; divider?: true }> = [
            { label: 'Edit', onClick: () => openDetail(row, true) },
            { label: 'View', onClick: () => openDetail(row) },
            ...consignmentSoMenuItems(row, () => navigate(soFromConsignmentPath('cn', row.id)), openSo),
            { divider: true as const },
          ];
          if (status !== 'CANCELLED') {
            items.push({ label: 'Cancel Note', danger: true, onClick: () => doCancel(row) });
          }
          if (status === 'CANCELLED') {
            items.push({ label: 'Reopen Note', onClick: () => void doReopen(row) });
          }
          return items;
        }}
      />

      {!searchTransition.resultsAreStale && <ListPager
        page={page}
        pageSize={pageSize}
        total={total}
        noun="notes"
        onPageChange={setPage}
        onPageSizeChange={(n) => { setPageSize(n); setPage(0); }}
      />}

      <ConsignmentNoteDrawer
        row={selected}
        canFinance={canFinance}
        salespersonName={selected?.salesperson_id ? staffById.get(selected.salesperson_id) ?? '—' : '—'}
        onClose={() => setSelected(null)}
        onOpenFull={() => selected && openDetail(selected)}
        onEdit={() => selected && openDetail(selected, true)}
        onCreateReturn={() => selected && createReturn(selected)}
        onCancel={() => selected && void doCancel(selected)}
        onReopen={() => selected && void doReopen(selected)}
        onTransferToSo={() => selected && navigate(soFromConsignmentPath('cn', selected.id))}
        onOpenSo={openSo}
      />
    </div>
  );
};

const buildColumns = (staffById: Map<string, string>, canFinance: boolean, onLoan: ReadonlyMap<string, number>): GridColumn<CnRow>[] => [
  {
    key: 'do_number', label: 'Note No.', width: 150, sortable: true,
    accessor: (r) => (
      <span style={{ fontWeight: 700, color: 'var(--hz-c-primary)', fontVariantNumeric: 'tabular-nums' }} className={cancelledDocNoClass(r.status)}>{r.do_number}</span>
    ),
    searchValue: (r) => `${r.do_number} ${r.status ?? ''}`,
    filterValue: (r) => r.do_number,
    filterType: 'numbering',
  },
  {
    key: 'do_date', label: 'Date', width: 110, sortable: true,
    accessor: (r) => fmtDateOrDash(r.do_date),
    searchValue: (r) => `${r.do_date ?? ''} ${fmtDateOrDash(r.do_date)}`,
    sortFn: (a, b) => (a.do_date ?? '').localeCompare(b.do_date ?? ''),
    filterType: 'date', dateValue: (r) => r.do_date,
  },
  {
    key: 'debtor_name', label: 'Customer', width: 220, sortable: true, groupable: true,
    accessor: (r) => r.debtor_name,
    searchValue: (r) => r.debtor_name,
  },
  {
    key: 'salesperson_id', label: 'Salesperson', width: 140, sortable: true, groupable: true,
    accessor: (r) => (r.salesperson_id ? staffById.get(r.salesperson_id) ?? '—' : '—'),
    searchValue: (r) => (r.salesperson_id ? staffById.get(r.salesperson_id) ?? '' : ''),
    groupValue: (r) => (r.salesperson_id ? staffById.get(r.salesperson_id) ?? '(none)' : '(none)'),
  },
  {
    key: 'sales_location', label: 'Location', width: 100, sortable: true, groupable: true,
    accessor: (r) => r.sales_location ?? '—',
    searchValue: (r) => r.sales_location ?? '',
    groupValue: (r) => r.sales_location ?? '(none)',
  },
  {
    key: 'expected_delivery_at', label: 'Expected', width: 110, sortable: true,
    accessor: (r) => fmtDateOrDash(r.expected_delivery_at),
    searchValue: (r) => r.expected_delivery_at ?? '',
    sortFn: (a, b) => (a.expected_delivery_at ?? '').localeCompare(b.expected_delivery_at ?? ''),
    filterType: 'date', dateValue: (r) => r.expected_delivery_at,
  },
  {
    key: 'customer_so_no', label: 'Ref No.', width: 130, sortable: true,
    accessor: (r) => r.customer_so_no ?? r.ref ?? '—',
    searchValue: (r) => `${r.customer_so_no ?? ''} ${r.ref ?? ''}`,
    sortFn: (a, b) => (a.customer_so_no ?? a.ref ?? '').localeCompare(b.customer_so_no ?? b.ref ?? ''),
  },
  {
    key: 'branding', label: 'Branding', width: 130, sortable: true, groupable: true,
    accessor: (r) => {
      const b = deriveBranding(r);
      return b ? <BrandingPill branding={b} /> : <span style={{ color: 'var(--fg-muted)' }}>—</span>;
    },
    searchValue: (r) => deriveBranding(r),
    exportValue: (r) => deriveBranding(r),
    groupValue: (r) => deriveBranding(r) || '(none)',
    sortFn: (a, b) => deriveBranding(a).localeCompare(deriveBranding(b)),
  },
  {
    key: 'venue', label: 'Venue', width: 180, sortable: true, groupable: true,
    accessor: (r) => r.venue ?? '—',
    searchValue: (r) => r.venue ?? '',
    groupValue: (r) => r.venue ?? '(none)',
  },
  {
    key: 'driver_name', label: 'Driver', width: 130, sortable: true, groupable: true,
    accessor: (r) => r.driver_name ?? '—',
    searchValue: (r) => r.driver_name ?? '',
    groupValue: (r) => r.driver_name ?? '(none)',
  },
  {
    key: 'local_total_sen', label: 'Local Total', width: 120, sortable: true, align: 'right',
    accessor: (r) => (
      <span style={{ fontWeight: 700, color: 'var(--c-ink)', fontVariantNumeric: 'tabular-nums' }}>{fmtSen(r.local_total_sen)}</span>
    ),
    searchValue: (r) => fmtSen(r.local_total_sen),
    exportValue: (r) => (r.local_total_sen ?? 0) / 100,
    exportFormat: 'money',
    sortFn: (a, b) => a.local_total_sen - b.local_total_sen,
  },
  {
    key: 'phone', label: 'Phone', width: 130, sortable: true,
    accessor: (r) => formatPhone(r.phone) || '',
    searchValue: (r) => `${r.phone ?? ''} ${formatPhone(r.phone) ?? ''}`,
  },
  {
    key: 'address1', label: 'Address 1', width: 180, sortable: true,
    accessor: (r) => r.address1 ?? '',
    searchValue: (r) => r.address1 ?? '',
  },
  {
    key: 'status', label: 'Status', width: 130, sortable: true, groupable: true,
    accessor: (r) => <StatusPill status={r.status} />,
    searchValue: (r) => STATUS_LABEL[r.status] ?? r.status,
    exportValue: (r) => STATUS_LABEL[r.status] ?? r.status.replace(/_/g, ' '),
    groupValue: (r) => r.status,
    sortFn: (a, b) => (a.status ?? '').localeCompare(b.status ?? ''),
  },
  {
    key: 'on_loan_qty', label: 'On loan', width: 90, sortable: true, align: 'right', groupable: false,
    accessor: (r) => onLoan.get(r.id) ?? 0,
    searchValue: (r) => String(onLoan.get(r.id) ?? 0),
    exportValue: (r) => onLoan.get(r.id) ?? 0,
    sortFn: (a, b) => (onLoan.get(a.id) ?? 0) - (onLoan.get(b.id) ?? 0),
  },
  {
    key: 'debtor_code', label: 'Customer Code', width: 120, sortable: true, defaultHidden: true,
    accessor: (r) => r.debtor_code ?? '',
    searchValue: (r) => r.debtor_code ?? '',
  },
  {
    key: 'email', label: 'Email', width: 180, sortable: true, defaultHidden: true,
    accessor: (r) => r.email ?? '',
    searchValue: (r) => r.email ?? '',
  },
  {
    key: 'customer_type', label: 'Customer Type', width: 120, sortable: true, groupable: true, defaultHidden: true,
    accessor: (r) => r.customer_type ?? '',
    searchValue: (r) => r.customer_type ?? '',
  },
  {
    key: 'building_type', label: 'Building Type', width: 120, sortable: true, groupable: true, defaultHidden: true,
    accessor: (r) => r.building_type ?? '',
    searchValue: (r) => r.building_type ?? '',
  },
  {
    key: 'address2', label: 'Address 2', width: 180, sortable: true, defaultHidden: true,
    accessor: (r) => r.address2 ?? '',
    searchValue: (r) => r.address2 ?? '',
  },
  {
    key: 'customer_state', label: 'State', width: 130, sortable: true, groupable: true, defaultHidden: true,
    accessor: (r) => myStateLabel(r.customer_state),
    searchValue: (r) => myStateLabel(r.customer_state),
  },
  {
    key: 'city', label: 'City', width: 130, sortable: true, groupable: true, defaultHidden: true,
    accessor: (r) => r.city ?? '',
    searchValue: (r) => r.city ?? '',
  },
  {
    key: 'postcode', label: 'Postcode', width: 100, sortable: true, defaultHidden: true,
    accessor: (r) => r.postcode ?? '',
    searchValue: (r) => r.postcode ?? '',
  },
  {
    key: 'customer_delivery_date', label: 'Delivery Date', width: 130, sortable: true, defaultHidden: true,
    accessor: (r) => fmtDateOrDash(r.customer_delivery_date),
    searchValue: (r) => `${r.customer_delivery_date ?? ''} ${fmtDateOrDash(r.customer_delivery_date)}`,
    filterType: 'date', dateValue: (r) => r.customer_delivery_date,
  },
  {
    key: 'vehicle', label: 'Vehicle', width: 120, sortable: true, defaultHidden: true,
    accessor: (r) => r.vehicle ?? '',
    searchValue: (r) => r.vehicle ?? '',
  },
  {
    key: 'note', label: 'Note', width: 200, sortable: true, defaultHidden: true,
    accessor: (r) => r.note ?? '',
    searchValue: (r) => r.note ?? '',
  },
  ...(canFinance
    ? ([
        {
          key: 'total_cost_sen', label: 'Cost Total', width: 120, sortable: true, align: 'right', defaultHidden: true,
          accessor: (r) => <span className={styles.money}>{fmtSen(r.total_cost_sen ?? 0)}</span>,
          searchValue: (r) => fmtSen(r.total_cost_sen ?? 0),
          exportValue: (r) => (r.total_cost_sen ?? 0) / 100,
          exportFormat: 'money',
          sortFn: (a, b) => (a.total_cost_sen ?? 0) - (b.total_cost_sen ?? 0),
        },
        {
          key: 'total_margin_sen', label: 'Margin', width: 120, sortable: true, align: 'right', defaultHidden: true,
          accessor: (r) => {
            const m = r.total_margin_sen ?? 0;
            if ((r.local_total_sen ?? 0) <= 0) return <span style={{ color: 'var(--fg-muted)' }}>—</span>;
            const color = m > 0 ? 'var(--c-secondary-a, #2F5D4F)' : m < 0 ? 'var(--c-festive-b, #B8331F)' : 'var(--fg-muted)';
            return <span className={styles.money} style={{ color, fontWeight: 600 }}>{fmtSen(m)}</span>;
          },
          searchValue: (r) => fmtSen(r.total_margin_sen ?? 0),
          exportValue: (r) => (r.total_margin_sen ?? 0) / 100,
          exportFormat: 'money',
          sortFn: (a, b) => (a.total_margin_sen ?? 0) - (b.total_margin_sen ?? 0),
        },
      ] as GridColumn<CnRow>[])
    : []),
];
