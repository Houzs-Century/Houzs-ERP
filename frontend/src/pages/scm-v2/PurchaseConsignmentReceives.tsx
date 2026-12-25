import { chipsText, useConsignmentSoldRows, soldSummaryBy, soldToWithAssigned, usePcReceiveAssigned, type ReceiveSoldSummary } from '../../vendor/scm/lib/consignment-sold-queries';
import { pcReceiveRowMenu } from './row-menus';
import { usePrintDocument } from '../../components/scm-v2/PrintChainProvider';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, Edit3, Undo2, Receipt, Printer, ArrowRightLeft, ClipboardList, Users } from 'lucide-react';
import { PrintPreviewBatchModal, usePrintPreview } from '../../components/scm-v2/PrintPreviewModal';
import { useChoice } from '../../vendor/scm/components/ChoiceDialog';
import { todayMyt } from '../../vendor/scm/lib/dates';
import { pcReceiveBundles, PCR_PDF_TITLE, printPcReceivesSeparately } from '../../lib/pcReceiveBatchPrint';
import type { PdfAction } from '../../vendor/scm/lib/pdf-common';
import { Button } from '@2990s/design-system';
import { Button as DrawerButton } from '../../components/Button';
import {
  QuickViewShell, DrawerMetaGrid, DrawerMeta, DrawerSection, DrawerKV, DrawerPartyCard,
  DrawerLines, DrawerLineRow, DrawerLineItem, DrawerTotals, DrawerTotal, drawerErrorText, type DrawerTone,
} from './QuickViewDrawerParts';
import {
  usePurchaseConsignmentReceives,
  useCancelPurchaseConsignmentReceive,
  usePurchaseConsignmentReceiveDetail,
  checkPcReceiveCancel,
  type PcReceiveCancelCheck,
} from '../../vendor/scm/lib/purchase-consignment-receive-queries';
import { DataGridCompat, type GridColumn } from '../../components/DataGridCompat';
import { usePrompt } from '../../vendor/scm/components/ConfirmDialog';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { StatusPill } from '../../vendor/scm/components/StatusPill';
import { statusLabel } from '../../../../shared/src/vendor/scm/lib/status-pill';
import { fmtDateOrDash, buildVariantSummary, fmtMoneySen, fmtQty, fmtSen } from '@2990s/shared';
import styles from './Suppliers.module.css';
import { PageHeader } from '../../components/Layout';
import { FilterPills } from '../../components/FilterPills';
import { convertToLink, transferFromColumnLabel, transferFromLabel, transferToLabel } from "../../lib/convertScope";
import { cancelledDocNoClass, cancelledRowClass } from '../../lib/scm';

const ICON = { size: 16, strokeWidth: 1.75 } as const;

const STATUS_CHIPS = ['all', 'POSTED', 'CLOSED', 'CANCELLED'] as const;

const fmtMoney = (centi: number, currency = 'MYR'): string =>
  !currency || currency === 'MYR' ? fmtSen(centi) : fmtMoneySen(centi, currency);

const PCR_LIST_STORAGE_KEY = 'pc-receive-list.layout.v1';

type GrnRow = Record<string, unknown> & {
  id: string;
  receive_number: string;
  status: string;
  received_at: string | null;
  delivery_note_ref: string | null;
  total_sen?: number;
  currency?: string;
  supplier?: { id: string; code: string; name: string } | null;
  purchase_consignment_order?: { id: string; pc_number: string } | null;
  warehouse?: { id: string; code: string } | null;
  return_numbers?: string[];
  has_children?: boolean;
};

type SoldCounts = ReadonlyMap<string, ReceiveSoldSummary>;


const soldToColumn = <T,>(
  sold: SoldCounts,
  keyOf: (r: T) => string,
  assignedOf: ((r: T) => ReadonlyArray<{ soDocNo: string }>) | null,
): GridColumn<T>[] => {
  const soldTo = (r: T): string[] => soldToWithAssigned(sold.get(keyOf(r))?.soldTo ?? [], assignedOf ? assignedOf(r) : []);
  return [
  {
    key: 'sold_to', label: 'Sold To', width: 170, sortable: true,
    accessor: (r) => {
      const xs = soldTo(r);
      return xs.length === 0 ? '—' : <span title={xs.join(', ')} style={{ fontWeight: 600, color: 'var(--hz-c-primary)' }}>{chipsText(xs)}</span>;
    },
    searchValue: (r) => soldTo(r).join(' '),
    exportValue: (r) => soldTo(r).join(', '),
    sortFn: (a, b) => (soldTo(a)[0] ?? '').localeCompare(soldTo(b)[0] ?? ''),
  },
  {
    key: 'sold_date', label: 'Sold Date', width: 130, sortable: true,
    accessor: (r) => {
      const xs = sold.get(keyOf(r))?.soldDates ?? [];
      return xs.length === 0 ? '—' : <span title={xs.map((d) => fmtDateOrDash(d)).join(', ')}>{chipsText(xs.map((d) => fmtDateOrDash(d)), 1)}</span>;
    },
    searchValue: (r) => (sold.get(keyOf(r))?.soldDates ?? []).join(' '),
    exportValue: (r) => (sold.get(keyOf(r))?.soldDates ?? []).join(', '),
    sortFn: (a, b) => (sold.get(keyOf(a))?.soldDates.at(-1) ?? '').localeCompare(sold.get(keyOf(b))?.soldDates.at(-1) ?? ''),
  },
  ];
};

const buildColumns = (sold: SoldCounts): GridColumn<GrnRow>[] => [
  {
    key: 'receive_number', label: 'Receive No.', width: 150, sortable: true,
    accessor: (g) => <span style={{ fontWeight: 700, color: 'var(--hz-c-primary)', fontVariantNumeric: 'tabular-nums' }} className={cancelledDocNoClass(g.status)}>{g.receive_number}</span>,
    searchValue: (g) => g.receive_number,
    exportValue: (g) => g.receive_number,
    sortFn: (a, b) => a.receive_number.localeCompare(b.receive_number),
  },
  {
    // Owner 2026-07-24: supplier NAME and CODE are separate columns on every
    // procurement table — code is no longer buried as the name's fallback.
    key: 'supplier', label: 'Supplier', width: 220, sortable: true, groupable: true,
    accessor: (g) => g.supplier?.name ?? '—',
    searchValue: (g) => g.supplier?.name ?? '',
    groupValue: (g) => g.supplier?.name ?? g.supplier?.code ?? '(none)',
    sortFn: (a, b) =>
      (a.supplier?.name ?? '').localeCompare(b.supplier?.name ?? ''),
  },
  {
    key: 'supplier_code', label: 'Supplier Code', width: 120, sortable: true,
    accessor: (g) => g.supplier?.code
      ? <span className={styles.codeChip}>{g.supplier.code}</span>
      : '—',
    searchValue: (g) => g.supplier?.code ?? '',
    filterValue: (g) => g.supplier?.code ?? '—',
    sortFn: (a, b) => (a.supplier?.code ?? '').localeCompare(b.supplier?.code ?? ''),
  },
  {
    key: 'pc_number', label: transferFromColumnLabel('pco'), width: 160, sortable: true, groupable: true,
    accessor: (g) => <span style={{ fontWeight: 700, color: 'var(--hz-c-primary)', fontVariantNumeric: 'tabular-nums' }}>{g.purchase_consignment_order?.pc_number ?? '—'}</span>,
    searchValue: (g) => g.purchase_consignment_order?.pc_number ?? '',
    exportValue: (g) => g.purchase_consignment_order?.pc_number ?? '',
    groupValue: (g) => g.purchase_consignment_order?.pc_number ?? '(none)',
  },
  {
    key: 'warehouse', label: 'Receive Into', width: 170, sortable: true,
    accessor: (g) => g.warehouse?.code ?? '—',
    searchValue: (g) => g.warehouse?.code ?? '',
    exportValue: (g) => g.warehouse?.code ?? '',
    sortFn: (a, b) => (a.warehouse?.code ?? '').localeCompare(b.warehouse?.code ?? ''),
  },
  {
    key: 'return_numbers', label: 'PC Return No.', width: 170,
    accessor: (g) => (g.return_numbers ?? []).join(', ') || '—',
    searchValue: (g) => (g.return_numbers ?? []).join(' '),
    exportValue: (g) => (g.return_numbers ?? []).join(', '),
  },
  {
    key: 'received_at', label: 'Received Date', width: 120, sortable: true,
    accessor: (g) => fmtDateOrDash(g.received_at),
    searchValue: (g) => g.received_at ?? '',
    sortFn: (a, b) => String(a.received_at ?? '').localeCompare(String(b.received_at ?? '')),
    filterType: 'date', dateValue: (g) => g.received_at,
  },
  {
    key: 'delivery_note_ref', label: 'DN Ref', width: 130, sortable: true,
    accessor: (g) => g.delivery_note_ref ?? '—',
    searchValue: (g) => g.delivery_note_ref ?? '',
  },
  {
    key: 'total_sen', label: 'Total', width: 130, sortable: true, align: 'right', groupable: false,
    accessor: (g) => (
      <span style={{ fontFamily: 'var(--font-mark)', color: 'var(--hz-c-primary)', fontWeight: 800 }}>
        {fmtMoney(Number(g.total_sen ?? 0), g.currency)}
      </span>
    ),
    searchValue: (g) => fmtMoney(Number(g.total_sen ?? 0), g.currency),
    exportValue: (g) => Number(g.total_sen ?? 0) / 100,
    exportFormat: 'money',
    sortFn: (a, b) => Number(a.total_sen ?? 0) - Number(b.total_sen ?? 0),
  },
  {
    key: 'status', label: 'Status', width: 130, sortable: true, groupable: true,
    accessor: (g) => <StatusPill docType="grn" status={g.status} />,
    searchValue: (g) => statusLabel('grn', g.status),
    exportValue: (g) => statusLabel('grn', g.status),
    groupValue: (g) => statusLabel('grn', g.status),
    sortFn: (a, b) => a.status.localeCompare(b.status),
  },
  {
    key: 'sold_qty', label: 'Sold', width: 90, sortable: true, align: 'right', groupable: false,
    accessor: (g) => sold.get(g.id)?.sold ?? 0,
    searchValue: (g) => String(sold.get(g.id)?.sold ?? 0),
    exportValue: (g) => sold.get(g.id)?.sold ?? 0,
    sortFn: (a, b) => (sold.get(a.id)?.sold ?? 0) - (sold.get(b.id)?.sold ?? 0),
  },
  {
    key: 'to_bill_qty', label: 'To Bill', width: 90, sortable: true, align: 'right', groupable: false,
    accessor: (g) => {
      const n = sold.get(g.id)?.toBill ?? 0;
      return n > 0 ? <span style={{ fontWeight: 700, color: 'var(--hz-c-warning-text, #b45309)' }}>{n}</span> : 0;
    },
    searchValue: (g) => String(sold.get(g.id)?.toBill ?? 0),
    exportValue: (g) => sold.get(g.id)?.toBill ?? 0,
    sortFn: (a, b) => (sold.get(a.id)?.toBill ?? 0) - (sold.get(b.id)?.toBill ?? 0),
  },
  ...soldToColumn<GrnRow>(sold, (g) => g.id, null),
];

type GrnItem = Record<string, unknown> & {
  id: string;
  item_code?: string | null;
  material_name?: string | null;
  description?: string | null;
  item_group?: string | null;
  variants?: Record<string, unknown> | null;
  qty?: number | null;
  qty_received?: number | null;
  unit_price_sen?: number | null;
  line_total_sen?: number | null;
  received_at?: string | null;
};

const buildDrilldownColumns = (
  currency: string,
  sold: SoldCounts,
  pco: { id: string; pc_number: string } | null,
  assignedOf: (it: GrnItem) => ReadonlyArray<{ soDocNo: string }>,
): GridColumn<GrnItem>[] => [
  {
    key: 'item_code', label: 'Item Code', width: 130,
    accessor: (it) => <span style={{ fontWeight: 700, color: 'var(--hz-c-primary)' }}>{it.item_code ?? '—'}</span>,
    searchValue: (it) => it.item_code ?? '',
    sortFn: (a, b) => (a.item_code ?? '').localeCompare(b.item_code ?? ''),
  },
  {
    key: 'source_pco', label: transferFromColumnLabel('pco'), width: 160,
    accessor: () => pco
      ? <Link to={`/scm/purchase-consignment-orders/${pco.id}`} onClick={(e) => e.stopPropagation()} style={{ fontWeight: 700, color: 'var(--hz-c-primary)', fontVariantNumeric: 'tabular-nums' }}>{pco.pc_number}</Link>
      : '—',
    searchValue: () => pco?.pc_number ?? '',
    exportValue: () => pco?.pc_number ?? '',
  },
  {
    key: 'description', label: 'Description', width: 260, minWidth: 180,
    accessor: (it) => (it.description ?? '').trim() || it.material_name || '—',
    searchValue: (it) => `${it.description ?? ''} ${it.material_name ?? ''}`.trim(),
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
    key: 'qty_received', label: 'Qty Received', width: 100, align: 'right',
    accessor: (it) => fmtQty(it.qty_received ?? it.qty ?? 0),
    exportValue: (it) => Number(it.qty_received ?? it.qty ?? 0),
    searchValue: (it) => String(it.qty_received ?? it.qty ?? 0),
    sortFn: (a, b) => Number(a.qty_received ?? a.qty ?? 0) - Number(b.qty_received ?? b.qty ?? 0),
  },
  {
    key: 'unit_price', label: 'Unit Price', width: 110, align: 'right',
    accessor: (it) => fmtMoney(Number(it.unit_price_sen ?? 0), currency),
    exportValue: (it) => Number(it.unit_price_sen ?? 0) / 100,
    exportFormat: 'rate',
    searchValue: (it) => String(it.unit_price_sen ?? 0),
    sortFn: (a, b) => Number(a.unit_price_sen ?? 0) - Number(b.unit_price_sen ?? 0),
  },
  {
    key: 'line_total', label: 'Line Total', width: 120, align: 'right',
    accessor: (it) => <span style={{ fontWeight: 700, color: 'var(--hz-c-primary)' }}>{fmtMoney(Number(it.line_total_sen ?? 0), currency)}</span>,
    exportValue: (it) => Number(it.line_total_sen ?? 0) / 100,
    exportFormat: 'money',
    searchValue: (it) => String(it.line_total_sen ?? 0),
    sortFn: (a, b) => Number(a.line_total_sen ?? 0) - Number(b.line_total_sen ?? 0),
  },
  {
    key: 'received_at', label: 'Receive Date', width: 120,
    accessor: (it) => fmtDateOrDash(it.received_at),
    searchValue: (it) => it.received_at ?? '',
    sortFn: (a, b) => String(a.received_at ?? '').localeCompare(String(b.received_at ?? '')),
    filterType: 'date', dateValue: (it) => it.received_at,
  },
  {
    key: 'sold', label: 'Sold', width: 80, align: 'right',
    accessor: (it) => sold.get(it.id)?.sold ?? 0,
    exportValue: (it) => sold.get(it.id)?.sold ?? 0,
  },
  {
    key: 'to_bill', label: 'To Bill', width: 80, align: 'right',
    accessor: (it) => sold.get(it.id)?.toBill ?? 0,
    exportValue: (it) => sold.get(it.id)?.toBill ?? 0,
  },
  ...soldToColumn<GrnItem>(sold, (it) => it.id, assignedOf),
];

const ExpandedLines = ({ grn, soldByLine }: { grn: GrnRow; soldByLine: SoldCounts }) => {
  const detail = usePurchaseConsignmentReceiveDetail(grn.id);
  const assignedQ = usePcReceiveAssigned(grn.id);
  const currency = grn.currency ?? 'MYR';

  if (detail.isLoading) {
    return <div style={{ padding: '8px 12px', fontSize: 'var(--fs-11)', color: 'var(--fg-muted)' }}>Loading lines…</div>;
  }
  if (detail.error) {
    return (
      <div style={{ padding: '8px 12px', fontSize: 'var(--fs-11)', color: 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))' }}>
        Failed to load lines: {detail.error instanceof Error ? detail.error.message : String(detail.error)}
      </div>
    );
  }
  const items = (detail.data?.items ?? []) as GrnItem[];
  if (items.length === 0) {
    return <div style={{ padding: '8px 12px', fontSize: 'var(--fs-11)', color: 'var(--fg-muted)' }}>No line items.</div>;
  }
  let subtotal = 0;
  for (const it of items) subtotal += Number(it.line_total_sen ?? 0);

  const assigned = assignedQ.data?.assigned ?? [];
  const columns = buildDrilldownColumns(currency, soldByLine, grn.purchase_consignment_order ?? null, (it) => assigned.filter((a) => a.receiveItemId === it.id));

  return (
    <div style={{ padding: 'var(--space-2) var(--space-3) var(--space-3) 40px', background: 'var(--c-cream)' }}>
      <DataGridCompat<GrnItem>
        rows={items}
        columns={columns}
        storageKey="pc-receive-drilldown-grid.v1"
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
        <span>Total <strong style={{ color: 'var(--hz-c-primary)' }}>{fmtMoney(subtotal, currency)}</strong></span>
      </div>
    </div>
  );
};

const pcrTone = (s: string): DrawerTone =>
  s === 'CLOSED' ? 'success' : s === 'CANCELLED' ? 'error' : s === 'DRAFT' ? 'neutral' : 'warning';
const PCR_LINE_COLS = 'grid-cols-[minmax(0,1fr)_44px_96px]';

export function PurchaseConsignmentReceiveDrawer({
  row, onClose, onOpenFull, onEdit, onCreateReturn, onCancel, onConvertToPi,
}: {
  row: GrnRow | null;
  onClose: () => void;
  onOpenFull: () => void;
  onEdit: () => void;
  onCreateReturn: () => void;
  onCancel: () => void;
  onConvertToPi: () => void;
}) {
  const detailQ = usePurchaseConsignmentReceiveDetail(row?.id ?? null);
  const items = (detailQ.data?.items ?? []) as GrnItem[];
  const status = row?.status ?? '';
  const isPosted = status === 'POSTED';
  const hasChildren = Boolean(row?.has_children);
  const currency = row?.currency ?? 'MYR';
  const lineSum = items.reduce((sum, it) => sum + Number(it.line_total_sen ?? 0), 0);
  const totalSen = items.length > 0 ? lineSum : Number(row?.total_sen ?? 0);

  return (
    <QuickViewShell
      open={Boolean(row)}
      onClose={onClose}
      ariaLabel={row ? `Purchase consignment receive ${row.receive_number}` : 'Purchase consignment receive details'}
      docNo={row?.receive_number ?? ''}
      docLabel="Purchase Consignment Receive"
      statusLabel={statusLabel('grn', status)}
      statusTone={pcrTone(status)}
      onOpenFull={onOpenFull}
      footer={row && (
        <>
          {isPosted && !hasChildren && <DrawerButton variant="ghost" icon={<Edit3 size={14} />} onClick={onEdit}>Edit</DrawerButton>}
          {isPosted && !hasChildren && <DrawerButton variant="ghost" className="text-err" onClick={onCancel}>Cancel</DrawerButton>}
          <div className="flex-1" />
          {isPosted && (
            <div className="order-first flex w-full gap-2" data-testid="pcr-drawer-transfers">
              <DrawerButton variant="secondary" icon={<Undo2 size={14} />} onClick={onCreateReturn} className="flex-1 justify-center whitespace-nowrap"
                title={transferToLabel('pct')} aria-label={transferToLabel('pct')}>Transfer to Return</DrawerButton>
              <DrawerButton variant="primary" icon={<Receipt size={14} />} onClick={onConvertToPi} className="flex-1 justify-center whitespace-nowrap">{transferToLabel('pi')}</DrawerButton>
            </div>
          )}
        </>
      )}
    >
      {row && (
        <>
          <div className="text-[19px] font-bold text-ink">{row.supplier?.name ?? '—'}</div>
          <div className="mt-1.5 text-[12.5px] text-ink-muted">Received {fmtDateOrDash(row.received_at)}</div>

          <DrawerMetaGrid>
            <DrawerMeta k={transferFromColumnLabel('pco')} v={row.purchase_consignment_order?.pc_number ?? '—'} mono />
            <DrawerMeta k="DN ref" v={row.delivery_note_ref || '—'} mono />
            <DrawerMeta k="Received date" v={fmtDateOrDash(row.received_at)} />
            <DrawerMeta k="Currency" v={currency} />
            <DrawerMeta k="Supplier code" v={row.supplier?.code ?? '—'} mono />
            <DrawerMeta k="Lines" v={String(items.length)} />
          </DrawerMetaGrid>

          <DrawerSection>Supplier</DrawerSection>
          <DrawerPartyCard name={row.supplier?.name ?? '—'} code={row.supplier?.code}>
            <DrawerKV k="Code" v={row.supplier?.code ?? '—'} />
          </DrawerPartyCard>

          <DrawerSection>Received lines</DrawerSection>
          <DrawerLines
            cols={PCR_LINE_COLS}
            headings={[{ label: 'Item' }, { label: 'Qty', right: true }, { label: 'Amount', right: true }]}
            loading={detailQ.isLoading}
            error={drawerErrorText(detailQ)}
            empty={items.length === 0}
          >
            {items.map((it) => {
              const manual = (it.description ?? '').trim();
              const summary = buildVariantSummary(it.item_group, it.variants);
              return (
                <DrawerLineRow key={it.id} cols={PCR_LINE_COLS}>
                  <DrawerLineItem primary={it.item_code ?? '—'} secondary={manual || summary || it.material_name} />
                  <span className="text-right font-money text-[12.5px] text-ink-secondary">{fmtQty(it.qty_received ?? it.qty ?? 0)}</span>
                  <span className="text-right font-money text-[12.5px] font-semibold text-ink">{fmtMoney(Number(it.line_total_sen ?? 0), currency)}</span>
                </DrawerLineRow>
              );
            })}
          </DrawerLines>

          <DrawerTotals>
            <DrawerTotal k="Total" v={fmtMoney(totalSen, currency)} strong />
          </DrawerTotals>
        </>
      )}
    </QuickViewShell>
  );
}

export const PurchaseConsignmentReceives = () => {
  const navigate = useNavigate();
  const [selected, setSelected] = useState<GrnRow | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const statusChip = searchParams.get('status') ?? 'all';
  const setStatusChip = (s: string) => {
    const next = new URLSearchParams(searchParams);
    if (s === 'all') next.delete('status'); else next.set('status', s);
    setSearchParams(next, { replace: true });
  };

  const { data, isLoading, error } = usePurchaseConsignmentReceives();
  const cancelReceive = useCancelPurchaseConsignmentReceive();
  const askPrompt = usePrompt();
  const notify = useNotify();

  const allRows = useMemo<GrnRow[]>(() => (data?.grns ?? []) as GrnRow[], [data]);
  const rows = useMemo<GrnRow[]>(
    () => (statusChip === 'all' ? allRows : allRows.filter((g) => g.status === statusChip)),
    [allRows, statusChip],
  );
  const soldQ = useConsignmentSoldRows(true);
  const soldCounts = useMemo(() => soldSummaryBy(soldQ.data?.rows ?? [], (r) => r.receiveId), [soldQ.data]);
  const soldByLine = useMemo(() => soldSummaryBy(soldQ.data?.rows ?? [], (r) => r.receiveItemId), [soldQ.data]);
  const columns = useMemo(() => buildColumns(soldCounts), [soldCounts]);
  const printDocument = usePrintDocument();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const goConvertToPi = (ids: string[]) => navigate(convertToLink('pcrToPi', ids));
  const goReturn = (g: GrnRow) => navigate(`/scm/purchase-consignment-returns/new?fromPcReceive=${g.id}`);
  const rowMenu = pcReceiveRowMenu<GrnRow>({
    open: (g) => navigate(`/scm/purchase-consignment-receives/${g.id}`),
    edit: (g) => navigate(`/scm/purchase-consignment-receives/${g.id}?edit=1`),
    print: printDocument,
    transferToPi: (g) => goConvertToPi([g.id]),
    transferToPr: goReturn,
    post: () => undefined,
    setHold: null,
    cancel: (g) => void doCancel(g),
    canBill: (g) => g.status === 'POSTED',
    canPost: () => false,
    canCancel: (g) => g.status === 'POSTED' && !g.has_children,
  });
  const pickedPosted = rows.filter((g) => selectedIds.has(g.id) && g.status === 'POSTED');
  const askChoice = useChoice();
  const [printingDocs, setPrintingDocs] = useState(false);
  const deliverSelected = async (action: PdfAction) => {
    const chosen = rows.filter((g) => selectedIds.has(g.id));
    if (printingDocs || chosen.length === 0) return;
    const how = chosen.length === 1 || action !== "save" ? "one" : await askChoice({
      title: `Print ${chosen.length} purchase consignment receives`,
      options: [
        { value: "one", label: "One combined PDF" },
        { value: "many", label: "Separate files", detail: "One PDF per document" },
      ],
    });
    if (how == null) return;
    setPrintingDocs(true);
    try {
      if (chosen.length === 1 || how === "many") {
        await printPcReceivesSeparately(chosen, action);
      } else {
        const { generateCombinedGrnPdf } = await import('../../vendor/scm/lib/grn-pdf');
        type Docs = Parameters<typeof generateCombinedGrnPdf>[0];
        const bundles = await pcReceiveBundles(chosen);
        await generateCombinedGrnPdf(bundles as unknown as Docs, {
          fileName: `consignment-receives-${todayMyt()}.pdf`, docTitle: PCR_PDF_TITLE, docNoLabel: 'Receive No', action,
        });
      }
      setSelectedIds(new Set());
    } catch (e) {
      void notify({ title: 'PDF generation failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
    } finally {
      setPrintingDocs(false);
    }
  };
  const batchPrint = usePrintPreview(deliverSelected);

  const doCancel = async (g: GrnRow) => {
    let check: PcReceiveCancelCheck;
    try { check = await checkPcReceiveCancel(g.id); }
    catch (e) { void notify({ title: 'Cancel failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' }); return; }
    if (!check.ok) { void notify({ title: `${g.receive_number} cannot be cancelled`, body: check.message, tone: 'error' }); return; }
    const reason = await askPrompt({
      title: `Cancel ${g.receive_number}?`,
      body: 'This reverses the receipt. Line items stay for audit.',
      confirmLabel: 'Cancel receipt',
      danger: true,
      input: { label: 'Why it is cancelled', required: true },
    });
    if (reason === null) return;
    cancelReceive.mutate({ id: g.id, reason }, {
      onSuccess: () => setSelected(null),
      onError: (e) => notify({ title: 'Cancel failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' }),
    });
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Procurement"
        title="Purchase Consignment Receives"
        primaryAction={
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <Button variant="secondary" size="sm" onClick={() => navigate('/scm/purchase-consignment-receives/from-pc-order')}>
              <ArrowRightLeft {...ICON} />
              <span>{transferFromLabel('pco')}</span>
            </Button>
            <Button variant="primary" size="sm" onClick={() => navigate('/scm/purchase-consignment-receives/new')}>
              <Plus {...ICON} />
              <span>New Purchase Consignment Receive</span>
            </Button>
          </div>
        }
        secondaryActions={[
          { label: 'Purchase Consignment Orders', icon: ClipboardList, onClick: () => navigate('/scm/purchase-consignment-orders') },
          { label: 'Suppliers', icon: Users, onClick: () => navigate('/scm/suppliers') },
        ]}
      />

      <p className={styles.eyebrow}>
        {isLoading ? 'Loading…' : `${rows.length} purchase consignment receives`}
      </p>

      {error && !isLoading && (
        <div className={styles.bannerWarn}>
          <strong>Failed to load.</strong>{' '}
          {error instanceof Error ? error.message : 'Something went wrong.'}
        </div>
      )}

      {selectedIds.size > 0 && (
        <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }} data-testid="pcr-selection-bar">
          <span style={{ fontSize: 'var(--fs-13)' }}>{selectedIds.size} selected</span>
          <Button variant="primary" size="sm" disabled={pickedPosted.length === 0} onClick={() => goConvertToPi(pickedPosted.map((g) => g.id))}>
            <Receipt {...ICON} /><span>{`${transferToLabel('pi')} (${pickedPosted.length})`}</span>
          </Button>
          <Button variant="secondary" size="sm" disabled={printingDocs} onClick={batchPrint.openPreview}>
            <Printer {...ICON} /><span>{printingDocs ? 'Printing…' : `Print all (${selectedIds.size})`}</span>
          </Button>
          <PrintPreviewBatchModal
            open={batchPrint.open}
            onClose={batchPrint.close}
            docTitle="Purchase Consignment Receives"
            docNos={rows.filter((g) => selectedIds.has(g.id)).map((g) => g.receive_number)}
            {...batchPrint.handlers}
          />
          <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>Clear</Button>
        </div>
      )}

      {/* The SO strip's own FilterPills slab (owner 2026-07-26). */}
      <FilterPills
        options={STATUS_CHIPS.map((s) => ({ value: s as string, label: s === 'all' ? 'All' : statusLabel('grn', s) }))}
        value={statusChip}
        onChange={(v) => setStatusChip(v)}
      />

      <DataGridCompat<GrnRow>
        rows={rows}
        columns={columns}
        storageKey={PCR_LIST_STORAGE_KEY}
        exportName="Purchase Consignment Receives"
        rowKey={(g) => g.id}
        getRowClassName={(g) => cancelledRowClass(g.status)}
        searchPlaceholder="Search receive no, supplier, DN ref…"
        loadedSearchLimit={1000}
        groupBanner={false}
        onRowClick={(g) => setSelected(g)}
        onRowDoubleClick={(g) => navigate(`/scm/purchase-consignment-receives/${g.id}`)}
        rowStyle={(g) => (g.status === 'CANCELLED' || g.status === 'CLOSED')
          ? { opacity: 0.55, filter: 'grayscale(0.6)' }
          : undefined}
        expandable={{
          renderExpansion: (g) => <ExpandedLines grn={g} soldByLine={soldByLine} />,
          rowExpansionKey: (g) => g.id,
        }}
        contextMenu={rowMenu}
        selectable={{
          selectedKeys: selectedIds,
          onToggle: (id) => setSelectedIds((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; }),
          onToggleAll: (keys, allSelected) => setSelectedIds((prev) => { const next = new Set(prev); for (const k of keys) { if (allSelected) next.delete(k); else next.add(k); } return next; }),
          checkboxOnly: true,
        }}
        isLoading={isLoading}
        emptyMessage='No receives yet — click "New Purchase Consignment Receive" to receive goods.'
      />

      <PurchaseConsignmentReceiveDrawer
        row={selected}
        onClose={() => setSelected(null)}
        onOpenFull={() => selected && navigate(`/scm/purchase-consignment-receives/${selected.id}`)}
        onEdit={() => selected && navigate(`/scm/purchase-consignment-receives/${selected.id}?edit=1`)}
        onCreateReturn={() => selected && goReturn(selected)}
        onConvertToPi={() => selected && goConvertToPi([selected.id])}
        onCancel={() => selected && void doCancel(selected)}
      />
    </div>
  );
};
