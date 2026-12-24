
import { useMemo, useState } from 'react';
import { chipsText, soldSummaryBy, soldToWithAssigned, useConsignmentSoldRows, usePcOrderAssigned, type ReceiveSoldSummary } from '../../vendor/scm/lib/consignment-sold-queries';
import { pcOrderRowMenu } from './row-menus';
import { usePrintDocument } from '../../components/scm-v2/PrintChainProvider';
import { pcOrderPrintChain } from '../../lib/printChain';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Edit3, PackageCheck, Printer } from 'lucide-react';
import { PrintPreviewBatchModal, usePrintPreview } from '../../components/scm-v2/PrintPreviewModal';
import { useChoice } from '../../vendor/scm/components/ChoiceDialog';
import { todayMyt } from '../../vendor/scm/lib/dates';
import { pcOrderDocs, PCO_PDF_TITLE, printPcOrdersSeparately } from '../../lib/pcOrderBatchPrint';
import type { PdfAction } from '../../vendor/scm/lib/pdf-common';
import { Button } from '@2990s/design-system';
import { Button as DrawerButton } from '../../components/Button';
import {
  QuickViewShell, DrawerMetaGrid, DrawerMeta, DrawerSection, DrawerKV, DrawerPartyCard,
  DrawerLines, DrawerLineRow, DrawerLineItem, DrawerTotals, DrawerTotal, drawerErrorText, type DrawerTone,
} from './QuickViewDrawerParts';
import { buildVariantSummary, fmtDateOrDash, fmtMoneySen, fmtQty, fmtSen } from '@2990s/shared';
import {
  usePurchaseConsignmentOrders,
  usePurchaseConsignmentOrderDetail,
  useCancelPurchaseConsignmentOrder,
} from '../../vendor/scm/lib/purchase-consignment-order-queries';
import {
  type PoHeaderRow,
  type PoItemRow,
  type Currency,
} from '../../vendor/scm/lib/suppliers-queries';
import { poStatusLabel } from '../../../../shared/src/vendor/scm/lib/po-status';
import { warehouseLabel } from '../../vendor/scm/lib/warehouse-label';
import { ItemGroupPill } from '../../vendor/scm/lib/category-badges';
import { DataGridCompat, type GridColumn } from '../../components/DataGridCompat';
import { cancelledDocNoClass, cancelledRowClass } from '../../lib/scm';
import { usePrompt } from '../../vendor/scm/components/ConfirmDialog';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { StatusPill } from '../../vendor/scm/components/StatusPill';
import styles from './Suppliers.module.css';
import { PageHeader } from '../../components/Layout';
import { useAuth } from '../../auth/AuthContext';
import { FilterPills } from '../../components/FilterPills';
import { supplierEmailList } from '../../vendor/shared/supplier-emails';

const ICON = { size: 16, strokeWidth: 1.75 } as const;

type StatusFilter = 'all' | 'outstanding' | 'cancelled';
const STATUS_CHIPS: { value: StatusFilter; label: string }[] = [
  { value: 'outstanding', label: 'Outstanding' },
  { value: 'all', label: 'All' },
  { value: 'cancelled', label: 'Cancelled' }
];

const fmtMoney = (centi: number, currency: Currency): string =>
  currency === 'MYR' ? fmtSen(centi) : fmtMoneySen(centi, currency);

const pcNo = (po: PoHeaderRow): string =>
  (po as { pc_number?: string }).pc_number ?? po.po_number ?? '';

const summarizeItems = (items: PoHeaderRow['items']): string | null => {
  if (!items || items.length === 0) return null;
  const HEAD = 3;
  const shown = items.slice(0, HEAD)
    .map((it) => `${it.item_code}×${it.qty}`)
    .join(' · ');
  const extra = items.length - HEAD;
  return extra > 0 ? `${shown} · +${extra} more` : shown;
};

const locationOf = (po: PoHeaderRow): string => warehouseLabel(po.purchase_location) ?? '';

const requestNoOf = (po: PoHeaderRow): string => po.productRequest?.requestNo ?? '';

const RequestLink = ({ no }: { no: string }) => {
  const { can } = useAuth();
  if (!can('scm.product_request.approve')) return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{no}</span>;
  return <Link to={`/scm/product-requests?q=${encodeURIComponent(no)}`} onClick={(e) => e.stopPropagation()} style={{ fontWeight: 700, color: 'var(--hz-c-primary)', fontVariantNumeric: 'tabular-nums' }}>{no}</Link>;
};

const PC_ORDER_LIST_STORAGE_KEY = 'pc-order-list.layout.v1';

type SoldCounts = ReadonlyMap<string, ReceiveSoldSummary>;

const soldColumns = <T,>(
  sold: SoldCounts,
  keyOf: (r: T) => string,
  assignedOf: ((r: T) => ReadonlyArray<{ soDocNo: string }>) | null,
): GridColumn<T>[] => {
  const soldTo = (r: T): string[] => soldToWithAssigned(sold.get(keyOf(r))?.soldTo ?? [], assignedOf ? assignedOf(r) : []);
  return [
    {
      key: 'sold_qty', label: 'Sold', width: 80, sortable: true, align: 'right', groupable: false,
      accessor: (r) => sold.get(keyOf(r))?.sold ?? 0,
      searchValue: (r) => String(sold.get(keyOf(r))?.sold ?? 0),
      exportValue: (r) => sold.get(keyOf(r))?.sold ?? 0,
      sortFn: (a, b) => (sold.get(keyOf(a))?.sold ?? 0) - (sold.get(keyOf(b))?.sold ?? 0),
    },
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
  ];
};

const buildColumns = (sold: SoldCounts): GridColumn<PoHeaderRow>[] => [
  {
    key: 'pc_number', label: 'P/CO No.', width: 150, sortable: true,
    accessor: (po) => <span style={{ fontWeight: 700, color: 'var(--hz-c-primary)', fontVariantNumeric: 'tabular-nums' }} className={cancelledDocNoClass(po.status)}>{pcNo(po)}</span>,
    searchValue: (po) => pcNo(po),
    exportValue: (po) => pcNo(po),
    sortFn: (a, b) => pcNo(a).localeCompare(pcNo(b)),
  },
  {
    key: 'product_request', label: 'Product Request', width: 160, sortable: true,
    accessor: (po) => requestNoOf(po) ? <RequestLink no={requestNoOf(po)} /> : '—',
    searchValue: (po) => requestNoOf(po),
    filterValue: (po) => requestNoOf(po) || '—',
    exportValue: (po) => requestNoOf(po),
    sortFn: (a, b) => requestNoOf(a).localeCompare(requestNoOf(b)),
  },
  {
    // Owner 2026-07-24: supplier NAME and CODE are separate columns on every
    // procurement table — code is no longer buried as the name's fallback.
    key: 'supplier', label: 'Supplier', width: 200, sortable: true, groupable: true,
    accessor: (po) => po.supplier?.name ?? '—',
    searchValue: (po) => po.supplier?.name ?? '',
    groupValue: (po) => po.supplier?.name ?? po.supplier?.code ?? '(none)',
    sortFn: (a, b) =>
      (a.supplier?.name ?? '').localeCompare(b.supplier?.name ?? ''),
  },
  {
    key: 'supplier_code', label: 'Supplier Code', width: 120, sortable: true,
    accessor: (po) => po.supplier?.code
      ? <span className={styles.codeChip}>{po.supplier.code}</span>
      : '—',
    searchValue: (po) => po.supplier?.code ?? '',
    filterValue: (po) => po.supplier?.code ?? '—',
    sortFn: (a, b) => (a.supplier?.code ?? '').localeCompare(b.supplier?.code ?? ''),
  },
  {
    key: 'items', label: 'Items', width: 320, sortable: false, groupable: false,
    accessor: (po) => {
      const summary = summarizeItems(po.items);
      return (
        <span
          title={(po.items ?? []).map((it) => `${it.item_code} × ${it.qty}`).join('\n')}
          style={{
            display: 'block',
            fontFamily: 'var(--font-mono)',
            fontSize: 'var(--fs-12)',
            color: summary ? 'var(--c-ink)' : 'var(--fg-muted)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {summary ?? '—'}
        </span>
      );
    },
    searchValue: (po) => (po.items ?? []).map((it) => `${it.item_code} ${it.qty}`).join(' '),
    exportValue: (po) => summarizeItems(po.items) ?? '',
  },
  {
    key: 'po_date', label: 'Date', width: 120, sortable: true,
    accessor: (po) => fmtDateOrDash(po.po_date),
    searchValue: (po) => po.po_date,
    sortFn: (a, b) => (a.po_date ?? '').localeCompare(b.po_date ?? ''),
    filterType: 'date', dateValue: (po) => po.po_date,
  },
  {
    key: 'expected_at', label: 'Expected', width: 120, sortable: true,
    accessor: (po) => fmtDateOrDash(po.expected_at),
    searchValue: (po) => po.expected_at ?? '',
    sortFn: (a, b) => (a.expected_at ?? '').localeCompare(b.expected_at ?? ''),
    filterType: 'date', dateValue: (po) => po.expected_at,
  },
  {
    key: 'purchase_location', label: 'Purchase Location', width: 170, sortable: true, groupable: true,
    accessor: (po) => locationOf(po) || '—',
    searchValue: (po) => locationOf(po),
    filterValue: (po) => locationOf(po) || '—',
    groupValue: (po) => locationOf(po) || '(none)',
    sortFn: (a, b) => locationOf(a).localeCompare(locationOf(b)),
  },
  {
    key: 'currency', label: 'Currency', width: 90, sortable: true, groupable: true,
    accessor: (po) => po.currency,
    searchValue: (po) => po.currency,
    groupValue: (po) => po.currency,
  },
  {
    key: 'total_sen', label: 'Total', width: 130, sortable: true, align: 'right', groupable: false,
    accessor: (po) => (
      <span style={{ fontFamily: 'var(--font-mark)', color: 'var(--hz-c-primary)', fontWeight: 800 }}>
        {fmtMoney(po.total_sen, po.currency)}
      </span>
    ),
    searchValue: (po) => fmtMoney(po.total_sen, po.currency),
    exportValue: (po) => (po.total_sen ?? 0) / 100,
    exportFormat: 'money',
    sortFn: (a, b) => a.total_sen - b.total_sen,
  },
  {
    key: 'status', label: 'Status', width: 160, sortable: true, groupable: true,
    accessor: (po) => <StatusPill docType="po" status={po.status} />,
    searchValue: (po) => poStatusLabel(po.status),
    exportValue: (po) => poStatusLabel(po.status),
    groupValue: (po) => poStatusLabel(po.status),
    sortFn: (a, b) => poStatusLabel(a.status).localeCompare(poStatusLabel(b.status)),
  },
  ...soldColumns<PoHeaderRow>(sold, (po) => po.id, null),
];

const pcoTone = (s: string): DrawerTone =>
  s === 'RECEIVED' ? 'success' : s === 'CANCELLED' ? 'error' : s === 'DRAFT' ? 'neutral' : 'warning';
const PCO_LINE_COLS = 'grid-cols-[minmax(0,1fr)_44px_96px]';

/** A PC Order takes a receive while it is submitted or part received: one rule for the row menu and the drawer. */
export const pcOrderCanReceive = (po: { status?: string | null }): boolean => po.status === 'SUBMITTED' || po.status === 'PARTIALLY_RECEIVED';
/** A PC Order cancels until it is received, cancelled, or has a live receive: one rule for the row menu and the drawer. */
export const pcOrderCanCancel = (po: { status?: string | null; has_children?: boolean | null }): boolean =>
  po.status !== 'CANCELLED' && po.status !== 'RECEIVED' && !po.has_children;

export function PurchaseConsignmentOrderDrawer({
  row, onClose, onOpenFull, onEdit, onPrint, onReceive, onCancel,
}: {
  row: PoHeaderRow | null;
  onClose: () => void;
  onOpenFull: () => void;
  onEdit: () => void;
  onPrint: () => void;
  onReceive: () => void;
  onCancel: () => void;
}) {
  const detailQ = usePurchaseConsignmentOrderDetail(row?.id ?? null);
  const items = detailQ.data?.items ?? [];
  const status = row?.status ?? '';
  const hasChildren = Boolean(row?.has_children);
  const canReceive = row ? pcOrderCanReceive(row) : false;
  const canCancel = row ? pcOrderCanCancel(row) : false;
  const currency: Currency = row?.currency ?? 'MYR';
  const lineSum = items.reduce((sum, it) => sum + it.line_total_sen, 0);
  const subtotalSen = items.length > 0 ? lineSum : row?.subtotal_sen ?? 0;

  return (
    <QuickViewShell
      open={Boolean(row)}
      onClose={onClose}
      ariaLabel={row ? `Purchase consignment order ${pcNo(row)}` : 'Purchase consignment order details'}
      docNo={row ? pcNo(row) : ''}
      docLabel="Purchase Consignment Order"
      statusLabel={row ? poStatusLabel(row.status) : ''}
      statusTone={pcoTone(status)}
      onOpenFull={onOpenFull}
      footer={row && (
        <>
          {!hasChildren && <DrawerButton variant="ghost" icon={<Edit3 size={14} />} onClick={onEdit}>Edit</DrawerButton>}
          <DrawerButton variant="ghost" icon={<Printer size={14} />} onClick={onPrint}>Print</DrawerButton>
          {canCancel && <DrawerButton variant="ghost" className="text-err" onClick={onCancel}>Cancel</DrawerButton>}
          <div className="flex-1" />
          {canReceive && (
            <DrawerButton variant="primary" icon={<PackageCheck size={14} />} onClick={onReceive}>Receive Goods</DrawerButton>
          )}
        </>
      )}
    >
      {row && (
        <>
          <div className="text-[19px] font-bold text-ink">{row.supplier?.name ?? '—'}</div>
          <div className="mt-1.5 text-[12.5px] text-ink-muted">Ordered {fmtDateOrDash(row.po_date)}</div>

          <DrawerMetaGrid>
            <DrawerMeta k="Supplier code" v={row.supplier?.code ?? '—'} mono />
            <DrawerMeta k="Order date" v={fmtDateOrDash(row.po_date)} />
            <DrawerMeta k="Expected" v={fmtDateOrDash(row.expected_at)} />
            <DrawerMeta k="Currency" v={row.currency} />
            <DrawerMeta k="Product request" v={requestNoOf(row) ? <RequestLink no={requestNoOf(row)} /> : '—'} />
            <DrawerMeta k="Purchase location" v={locationOf(row) || '—'} />
            <DrawerMeta k="Lines" v={String(items.length || row.items?.length || 0)} />
          </DrawerMetaGrid>

          <DrawerSection>Supplier</DrawerSection>
          <DrawerPartyCard name={row.supplier?.name ?? '—'} code={row.supplier?.code}>
            <DrawerKV k="Contact" v={row.supplier?.contact_person || '—'} />
            <DrawerKV k="Phone" v={row.supplier?.phone || '—'} />
            <DrawerKV k="Email" v={supplierEmailList(row.supplier).join(', ') || '—'} />
            <DrawerKV k="Address" v={row.supplier?.address || '—'} />
            {row.notes ? <DrawerKV k="Notes" v={row.notes} /> : null}
          </DrawerPartyCard>

          <DrawerSection>Order lines</DrawerSection>
          <DrawerLines
            cols={PCO_LINE_COLS}
            headings={[{ label: 'Item' }, { label: 'Qty', right: true }, { label: 'Amount', right: true }]}
            loading={detailQ.isLoading}
            error={drawerErrorText(detailQ)}
            empty={items.length === 0}
          >
            {items.map((it) => {
              const manual = (it.description ?? '').trim();
              const summary = buildVariantSummary(it.item_group ?? null, it.variants ?? null);
              return (
                <DrawerLineRow key={it.id} cols={PCO_LINE_COLS}>
                  <DrawerLineItem
                    pill={<ItemGroupPill group={it.item_group ?? null} />}
                    primary={it.item_code}
                    secondary={manual || summary || it.material_name}
                  />
                  <span className="text-right font-money text-[12.5px] text-ink-secondary">{fmtQty(it.qty)}</span>
                  <span className="text-right font-money text-[12.5px] font-semibold text-ink">{fmtMoney(it.line_total_sen, currency)}</span>
                </DrawerLineRow>
              );
            })}
          </DrawerLines>

          <DrawerTotals>
            <DrawerTotal k="Subtotal" v={fmtMoney(subtotalSen, currency)} />
            {row.tax_sen ? <DrawerTotal k="Tax" v={fmtMoney(row.tax_sen, currency)} /> : null}
            <DrawerTotal k="Total" v={fmtMoney(row.total_sen, currency)} strong />
          </DrawerTotals>
        </>
      )}
    </QuickViewShell>
  );
}

export const PurchaseConsignmentOrders = () => {
  const [status, setStatus] = useState<StatusFilter>('outstanding');
  const [selected, setSelected] = useState<PoHeaderRow | null>(null);
  const navigate = useNavigate();
  const cancelPo = useCancelPurchaseConsignmentOrder();
  const askPrompt = usePrompt();
  const notify = useNotify();

  const { data, isLoading, error } = usePurchaseConsignmentOrders();
  const rows = useMemo(() => {
    const all = data ?? [];
    if (status === 'all') return all;
    if (status === 'cancelled') return all.filter((r) => r.status === 'CANCELLED');
    return all.filter((r) => r.status === 'SUBMITTED' || r.status === 'PARTIALLY_RECEIVED');
  }, [data, status]);

  const soldQ = useConsignmentSoldRows(true);
  const soldByOrder = useMemo(() => soldSummaryBy(soldQ.data?.rows ?? [], (r) => r.pcOrderId), [soldQ.data]);
  const columns = useMemo(() => buildColumns(soldByOrder), [soldByOrder]);

  const printDocument = usePrintDocument();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const askChoice = useChoice();
  const [printingDocs, setPrintingDocs] = useState(false);
  const ticked = rows.filter((po) => selectedIds.has(po.id)).map((po) => ({ id: po.id, pc_number: pcNo(po) }));
  const deliverSelected = async (action: PdfAction) => {
    if (printingDocs || ticked.length === 0) return;
    const how = ticked.length === 1 || action !== "save" ? "one" : await askChoice({
      title: `Print ${ticked.length} purchase consignment orders`,
      options: [
        { value: "one", label: "One combined PDF" },
        { value: "many", label: "Separate files", detail: "One PDF per document" },
      ],
    });
    if (how == null) return;
    setPrintingDocs(true);
    try {
      if (ticked.length === 1 || how === "many") {
        await printPcOrdersSeparately(ticked, action);
      } else {
        const { generateCombinedPurchaseOrderPdf } = await import('../../vendor/scm/lib/purchase-order-pdf');
        type Docs = Parameters<typeof generateCombinedPurchaseOrderPdf>[0];
        await generateCombinedPurchaseOrderPdf(await pcOrderDocs(ticked) as unknown as Docs, {
          fileName: `purchase-consignment-orders-${todayMyt()}.pdf`, docTitle: PCO_PDF_TITLE, action,
        });
      }
    } catch (e) {
      void notify({ title: 'PDF generation failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
    } finally {
      setPrintingDocs(false);
    }
  };
  const batchPrint = usePrintPreview(deliverSelected);
  const rowMenu = pcOrderRowMenu<PoHeaderRow & { pc_number: string }>({
    open: (po) => navigate(`/scm/purchase-consignment-orders/${po.id}`),
    edit: (po) => navigate(`/scm/purchase-consignment-orders/${po.id}?edit=1`),
    copyAsNew: (po) => navigate(`/scm/purchase-consignment-orders/new?copyFrom=${po.id}`),
    print: printDocument,
    transferToReceipt: (po) => navigate(`/scm/purchase-consignment-receives/new?fromPcOrder=${po.id}`),
    setHold: null,
    cancel: (po) => void doCancelPo(po),
    canReceive: pcOrderCanReceive,
    canCancel: pcOrderCanCancel,
    isDraft: (po) => po.status === 'DRAFT',
  });
  const doCancelPo = async (po: PoHeaderRow) => {
    const reason = await askPrompt({
      title: `Cancel ${pcNo(po)}?`, 
      body: 'It will stop proceeding.', 
      confirmLabel: 'Cancel order', 
      danger: true,
      input: { label: 'Why it is cancelled', required: true },
    });
    if (reason === null) return;
    cancelPo.mutate({id:po.id, reason}, {
      onSuccess: () => setSelected(null),
      onError: (e) => notify({ title: 'Cancel failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' }),
    });
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Procurement"
        title="Purchase Consignment Orders"
        actions={
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <Button variant="primary" size="sm" onClick={() => navigate('/scm/purchase-consignment-orders/new')}>
              <Plus {...ICON} />
              <span>New Purchase Consignment Order</span>
            </Button>
          </div>
        }
      />

      {/* The SO strip's own FilterPills slab (owner 2026-07-26, red box on
          the Outstanding/All strip) — the shared component, not a spec copy. */}
      <FilterPills
        options={STATUS_CHIPS.map((c) => ({ value: c.value as string, label: c.label }))}
        value={status}
        onChange={(v) => setStatus(v as StatusFilter)}
      />

      <p className={styles.eyebrow}>
        {isLoading ? 'Loading…' : `${rows.length} purchase consignment orders`}
      </p>

      {error && !isLoading && (
        <div className={styles.bannerWarn}>
          <strong>Failed to load.</strong>{' '}
          {error instanceof Error ? error.message : 'Something went wrong.'}
        </div>
      )}

      {ticked.length > 0 && (
        <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }} data-testid="pco-selection-bar">
          <span style={{ fontSize: 'var(--fs-13)' }}>{ticked.length} selected</span>
          <Button variant="secondary" size="sm" disabled={printingDocs} onClick={batchPrint.openPreview}>
            <Printer {...ICON} /><span>{printingDocs ? 'Printing…' : `Print all (${ticked.length})`}</span>
          </Button>
          <PrintPreviewBatchModal
            open={batchPrint.open}
            onClose={batchPrint.close}
            docTitle="Purchase Consignment Orders"
            docNos={ticked.map((po) => po.pc_number)}
            {...batchPrint.handlers}
          />
          <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>Clear</Button>
        </div>
      )}

      <DataGridCompat<PoHeaderRow>
        rows={rows}
        columns={columns}
        storageKey={PC_ORDER_LIST_STORAGE_KEY}
        exportName="Purchase Consignment Orders"
        rowKey={(po) => po.id}
        getRowClassName={(po) => cancelledRowClass(po.status)}
        searchPlaceholder="Search P/CO no, supplier, code…"
        loadedSearchLimit={1000}
        groupBanner={false}
        onRowClick={(po) => setSelected(po)}
        onRowDoubleClick={(po) => navigate(`/scm/purchase-consignment-orders/${po.id}`)}
        expandable={{
          renderExpansion: (po) => <ExpandedLines po={po} />,
          rowExpansionKey: (po) => po.id,
        }}
        rowStyle={(po) => po.status === 'CANCELLED'
          ? { opacity: 0.55, filter: 'grayscale(0.6)' }
          : undefined}
        contextMenu={(po) => rowMenu({ ...po, pc_number: pcNo(po) })}
        selectable={{
          selectedKeys: selectedIds,
          onToggle: (id) => setSelectedIds((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; }),
          onToggleAll: (keys, allSelected) => setSelectedIds((prev) => { const next = new Set(prev); for (const k of keys) { if (allSelected) next.delete(k); else next.add(k); } return next; }),
          checkboxOnly: true,
        }}
        isLoading={isLoading}
        emptyMessage='No orders yet — click "New Purchase Consignment Order" to start.'
      />

      <PurchaseConsignmentOrderDrawer
        row={selected}
        onClose={() => setSelected(null)}
        onOpenFull={() => selected && navigate(`/scm/purchase-consignment-orders/${selected.id}`)}
        onEdit={() => selected && navigate(`/scm/purchase-consignment-orders/${selected.id}?edit=1`)}
        onReceive={() => selected && navigate(`/scm/purchase-consignment-receives/new?fromPcOrder=${selected.id}`)}
        onPrint={() => selected && printDocument(pcOrderPrintChain({ id: selected.id, pc_number: pcNo(selected) }).own)}
        onCancel={() => selected && void doCancelPo(selected)}
      />
    </div>
  );
};

const buildDrilldownColumns = (
  currency: Currency,
  headerExpectedAt: string | null,
  sold: SoldCounts,
  assignedOf: (it: PoItemRow) => ReadonlyArray<{ soDocNo: string }>,
): GridColumn<PoItemRow>[] => [
  {
    key: 'group', label: 'Group', width: 90, groupable: true,
    accessor: (it) => <ItemGroupPill group={it.item_group ?? null} />,
    searchValue: (it) => it.item_group ?? '',
    groupValue: (it) => it.item_group ?? '(none)',
    sortFn: (a, b) => (a.item_group ?? '').localeCompare(b.item_group ?? ''),
  },
  {
    key: 'item_code', label: 'Item Code', width: 130,
    accessor: (it) => <span style={{ fontWeight: 700, color: 'var(--hz-c-primary)' }}>{it.item_code}</span>,
    searchValue: (it) => it.item_code,
    sortFn: (a, b) => (a.item_code ?? '').localeCompare(b.item_code ?? ''),
  },
  {
    key: 'description', label: 'Description', width: 240, minWidth: 180,
    accessor: (it) => {
      const manual = (it.description ?? '').trim();
      if (manual) return <div>{manual}</div>;
      const summary = buildVariantSummary(it.item_group ?? null, it.variants ?? null);
      return summary || it.material_name || '—';
    },
    searchValue: (it) => `${it.description ?? ''} ${buildVariantSummary(it.item_group ?? null, it.variants ?? null)} ${it.material_name ?? ''}`.trim(),
  },
  {
    key: 'description2', label: 'Description 2', width: 220, minWidth: 160,
    accessor: (it) => {
      const summary = buildVariantSummary(it.item_group ?? null, it.variants ?? null);
      return summary ? <div>{summary}</div> : <span style={{ color: 'var(--fg-muted)' }}>—</span>;
    },
    searchValue: (it) => buildVariantSummary(it.item_group ?? null, it.variants ?? null),
  },
  {
    key: 'uom', label: 'UOM', width: 70,
    accessor: (it) => it.uom || 'UNIT',
    searchValue: (it) => it.uom || 'UNIT',
  },
  {
    key: 'ordered', label: 'Ordered', width: 70, align: 'right',
    accessor: (it) => fmtQty(it.qty ?? 0),
    exportValue: (it) => it.qty,
    searchValue: (it) => String(it.qty ?? 0),
    sortFn: (a, b) => Number(a.qty ?? 0) - Number(b.qty ?? 0),
  },
  {
    key: 'delivery_date', label: 'Delivery Date', width: 120,
    accessor: (it) => {
      const due = it.delivery_date ?? headerExpectedAt ?? null;
      return due
        ? <span style={{ whiteSpace: 'nowrap' }}>{fmtDateOrDash(due)}</span>
        : <span style={{ color: 'var(--fg-muted)' }}>—</span>;
    },
    searchValue: (it) => it.delivery_date ?? headerExpectedAt ?? '',
    sortFn: (a, b) => (a.delivery_date ?? headerExpectedAt ?? '').localeCompare(b.delivery_date ?? headerExpectedAt ?? ''),
    filterType: 'date', dateValue: (it) => it.delivery_date ?? headerExpectedAt,
  },
  {
    key: 'unit_price', label: 'Unit Price', width: 100, align: 'right',
    accessor: (it) => fmtMoney(Number(it.unit_price_sen ?? 0), currency),
    exportValue: (it) => it.unit_price_sen / 100,
    exportFormat: 'rate',
    searchValue: (it) => String(it.unit_price_sen ?? 0),
    sortFn: (a, b) => Number(a.unit_price_sen ?? 0) - Number(b.unit_price_sen ?? 0),
  },
  {
    key: 'line_total', label: 'Line Total', width: 110, align: 'right',
    accessor: (it) => <span style={{ fontWeight: 700, color: 'var(--hz-c-primary)' }}>{fmtMoney(Number(it.line_total_sen ?? 0), currency)}</span>,
    exportValue: (it) => it.line_total_sen / 100,
    exportFormat: 'money',
    searchValue: (it) => String(it.line_total_sen ?? 0),
    sortFn: (a, b) => Number(a.line_total_sen ?? 0) - Number(b.line_total_sen ?? 0),
  },
  ...soldColumns<PoItemRow>(sold, (it) => it.id, assignedOf),
];

const ExpandedLines = ({ po }: { po: PoHeaderRow }) => {
  const detail = usePurchaseConsignmentOrderDetail(po.id);
  const soldQ = useConsignmentSoldRows(true);
  const assignedQ = usePcOrderAssigned(po.id);

  if (detail.isLoading) {
    return (
      <div style={{ padding: 'var(--space-2) var(--space-3) var(--space-3) 40px', background: 'var(--c-cream)' }}>
        <p style={{ fontSize: 'var(--fs-11)', color: 'var(--fg-muted)', margin: 0 }}>Loading lines for {pcNo(po)}…</p>
      </div>
    );
  }
  if (detail.error) {
    return (
      <div style={{ padding: 'var(--space-2) var(--space-3) var(--space-3) 40px', background: 'var(--c-cream)' }}>
        <p style={{ fontSize: 'var(--fs-11)', color: 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))', margin: 0 }}>
          Failed to load lines: {detail.error instanceof Error ? detail.error.message : String(detail.error)}
        </p>
      </div>
    );
  }

  const items = (detail.data?.items ?? []) as PoItemRow[];
  if (items.length === 0) {
    return (
      <div style={{ padding: 'var(--space-2) var(--space-3) var(--space-3) 40px', background: 'var(--c-cream)' }}>
        <p style={{ fontSize: 'var(--fs-11)', color: 'var(--fg-muted)', margin: 0 }}>No line items.</p>
      </div>
    );
  }

  let subtotal = 0;
  for (const it of items) subtotal += Number(it.line_total_sen ?? 0);

  const soldByLine = soldSummaryBy(soldQ.data?.rows ?? [], (r) => r.pcOrderItemId);
  const assigned = assignedQ.data?.assigned ?? [];
  const columns = buildDrilldownColumns(po.currency, po.expected_at ?? null, soldByLine, (it) => assigned.filter((a) => a.pcOrderItemId === it.id));

  return (
    <div style={{ padding: 'var(--space-2) var(--space-3) var(--space-3) 40px', background: 'var(--c-cream)' }}>
      <DataGridCompat<PoItemRow>
        rows={items}
        columns={columns}
        storageKey="pc-order-drilldown-grid.v1"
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
        <span>Total <strong style={{ color: 'var(--hz-c-primary)' }}>{fmtMoney(subtotal, po.currency)}</strong></span>
      </div>
    </div>
  );
};
