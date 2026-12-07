import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Receipt, Undo2 } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { fmtDateOrDash, fmtQty } from '@2990s/shared';
import { DataGridCompat, type GridColumn } from '../../components/DataGridCompat';
import { PageHeader } from '../../components/Layout';
import { FilterPills } from '../../components/FilterPills';
import { TonedPill } from '../../vendor/scm/components/StatusPill';
import { usePrompt } from '../../vendor/scm/components/PromptDialog';
import { useConfirm } from '../../vendor/scm/components/ConfirmDialog';
import {
  CONSIGNMENT_SOLD_STATUS_LABEL, useClearSupplierInvoiced, useConsignmentSold, useMarkSupplierInvoiced,
  type ConsignmentSoldRow, type ConsignmentSoldStatus,
} from '../../vendor/scm/lib/consignment-sold-queries';
import styles from './Suppliers.module.css';

const ICON = { size: 16, strokeWidth: 1.75 } as const;
const STORAGE_KEY = 'pc-sold-list.layout.v1';

const STATUS_CHIPS = [
  { value: 'TO_BILL', label: 'To bill' },
  { value: 'INVOICED', label: 'Supplier invoiced' },
  { value: 'RETURNED', label: 'Returned' },
  { value: 'ALL', label: 'All' },
] as const;

const TONE: Record<ConsignmentSoldStatus, 'pending' | 'success' | 'neutral'> = { TO_BILL: 'pending', INVOICED: 'success', RETURNED: 'neutral' };

const docLink = (text: string | null, onClick: (() => void) | null) => (text
  ? (
    <span
      role={onClick ? 'link' : undefined}
      onClick={onClick ? (e) => { e.stopPropagation(); onClick(); } : undefined}
      style={{ fontWeight: 700, color: 'var(--hz-c-primary)', fontVariantNumeric: 'tabular-nums', cursor: onClick ? 'pointer' : undefined }}
    >{text}</span>
  )
  : '—');

/** The Consignment Sold columns, shared by the list page and the PC Order / PC Receive "Sold to" sections. */
export function buildSoldColumns(go: (path: string) => void, opts: { withSupplier: boolean }): GridColumn<ConsignmentSoldRow>[] {
  const cols: GridColumn<ConsignmentSoldRow>[] = [];
  if (opts.withSupplier) {
    cols.push({
      key: 'supplier', label: 'Supplier', width: 200, sortable: true, groupable: true,
      accessor: (r) => r.supplierName ?? r.supplierCode ?? '—',
      searchValue: (r) => `${r.supplierName ?? ''} ${r.supplierCode ?? ''}`,
      filterValue: (r) => r.supplierName ?? r.supplierCode ?? '—',
      groupValue: (r) => r.supplierName ?? r.supplierCode ?? '(none)',
      exportValue: (r) => r.supplierName ?? r.supplierCode ?? '',
      sortFn: (a, b) => (a.supplierName ?? '').localeCompare(b.supplierName ?? ''),
    });
  }
  cols.push(
    {
      key: 'pc_order', label: 'PC Order', width: 150, sortable: true, groupable: true,
      accessor: (r) => docLink(r.pcOrderNo, r.pcOrderId ? () => go(`/scm/purchase-consignment-orders/${r.pcOrderId}`) : null),
      searchValue: (r) => r.pcOrderNo ?? '', exportValue: (r) => r.pcOrderNo ?? '',
      sortFn: (a, b) => (a.pcOrderNo ?? '').localeCompare(b.pcOrderNo ?? ''),
    },
    {
      key: 'pc_receive', label: 'PC Receive', width: 150, sortable: true, groupable: true,
      accessor: (r) => docLink(r.receiveNumber, r.receiveId ? () => go(`/scm/purchase-consignment-receives/${r.receiveId}`) : null),
      searchValue: (r) => r.receiveNumber ?? '', exportValue: (r) => r.receiveNumber ?? '',
      sortFn: (a, b) => (a.receiveNumber ?? '').localeCompare(b.receiveNumber ?? ''),
    },
    {
      key: 'item_code', label: 'Item Code', width: 150, sortable: true,
      accessor: (r) => <span className={styles.codeChip}>{r.itemCode}</span>,
      searchValue: (r) => r.itemCode, exportValue: (r) => r.itemCode, filterValue: (r) => r.itemCode,
      sortFn: (a, b) => a.itemCode.localeCompare(b.itemCode),
    },
    {
      key: 'variant', label: 'Variant', width: 200,
      accessor: (r) => r.variantLabel || r.variantKey || <span style={{ color: 'var(--fg-muted)' }}>—</span>,
      searchValue: (r) => r.variantLabel ?? r.variantKey, exportValue: (r) => r.variantLabel ?? r.variantKey,
    },
    {
      key: 'qty_sold', label: 'Qty Sold', width: 90, align: 'right', sortable: true,
      accessor: (r) => fmtQty(r.qtySold),
      exportValue: (r) => r.qtySold, searchValue: (r) => String(r.qtySold),
      sortFn: (a, b) => a.qtySold - b.qtySold,
    },
    {
      key: 'qty_returned', label: 'Returned', width: 90, align: 'right', sortable: true,
      accessor: (r) => (r.qtyReturned > 0 ? fmtQty(r.qtyReturned) : '—'),
      exportValue: (r) => r.qtyReturned, searchValue: (r) => String(r.qtyReturned),
      sortFn: (a, b) => a.qtyReturned - b.qtyReturned,
    },
    {
      key: 'so', label: 'Sales Order', width: 150, sortable: true,
      accessor: (r) => docLink(r.soDocNo, r.soDocNo ? () => go(`/scm/sales-orders/${encodeURIComponent(r.soDocNo!)}`) : null),
      searchValue: (r) => r.soDocNo ?? '', exportValue: (r) => r.soDocNo ?? '',
      sortFn: (a, b) => (a.soDocNo ?? '').localeCompare(b.soDocNo ?? ''),
    },
    {
      key: 'do', label: 'Delivery Order', width: 150, sortable: true,
      accessor: (r) => docLink(r.doNumber, () => go(`/scm/delivery-orders/${r.deliveryOrderId}`)),
      searchValue: (r) => r.doNumber ?? '', exportValue: (r) => r.doNumber ?? '',
      sortFn: (a, b) => (a.doNumber ?? '').localeCompare(b.doNumber ?? ''),
    },
    {
      key: 'customer', label: 'Customer', width: 200, sortable: true,
      accessor: (r) => r.customerName ?? '—',
      searchValue: (r) => r.customerName ?? '', exportValue: (r) => r.customerName ?? '',
      sortFn: (a, b) => (a.customerName ?? '').localeCompare(b.customerName ?? ''),
    },
    {
      key: 'shipped_at', label: 'Shipped Date', width: 120, sortable: true,
      accessor: (r) => fmtDateOrDash(r.shippedAt),
      searchValue: (r) => r.shippedAt ?? '', exportValue: (r) => r.shippedAt ?? '',
      filterType: 'date', dateValue: (r) => r.shippedAt,
      sortFn: (a, b) => String(a.shippedAt ?? '').localeCompare(String(b.shippedAt ?? '')),
    },
    {
      key: 'status', label: 'Status', width: 140, sortable: true, groupable: true,
      accessor: (r) => <TonedPill label={CONSIGNMENT_SOLD_STATUS_LABEL[r.status]} tone={TONE[r.status]} />,
      searchValue: (r) => CONSIGNMENT_SOLD_STATUS_LABEL[r.status], exportValue: (r) => CONSIGNMENT_SOLD_STATUS_LABEL[r.status],
      filterValue: (r) => CONSIGNMENT_SOLD_STATUS_LABEL[r.status], groupValue: (r) => CONSIGNMENT_SOLD_STATUS_LABEL[r.status],
      sortFn: (a, b) => a.status.localeCompare(b.status),
    },
    {
      key: 'supplier_invoice', label: 'Supplier Invoice No.', width: 160, sortable: true,
      accessor: (r) => r.supplierInvoiceNo ? <span className={styles.codeChip}>{r.supplierInvoiceNo}</span> : '—',
      searchValue: (r) => r.supplierInvoiceNo ?? '', exportValue: (r) => r.supplierInvoiceNo ?? '',
      sortFn: (a, b) => (a.supplierInvoiceNo ?? '').localeCompare(b.supplierInvoiceNo ?? ''),
    },
  );
  return cols;
}

export const PurchaseConsignmentSold = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const status = searchParams.get('status') ?? 'TO_BILL';
  const setStatus = (s: string) => {
    const next = new URLSearchParams(searchParams);
    if (s === 'TO_BILL') next.delete('status'); else next.set('status', s);
    setSearchParams(next, { replace: true });
    setPicked(new Set());
  };
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const { data, isLoading, error } = useConsignmentSold({ status, supplierId: '', from: '', to: '' });
  const mark = useMarkSupplierInvoiced();
  const clear = useClearSupplierInvoiced();
  const askPrompt = usePrompt();
  const askConfirm = useConfirm();

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const columns = useMemo(() => buildSoldColumns((p) => navigate(p), { withSupplier: true }), [navigate]);
  const pickedRows = rows.filter((r) => picked.has(r.key));
  const canMark = pickedRows.length > 0 && pickedRows.every((r) => r.status === 'TO_BILL');
  const canClear = pickedRows.length > 0 && pickedRows.every((r) => r.status === 'INVOICED');

  const doMark = async (list: ConsignmentSoldRow[]) => {
    const suppliers = new Set(list.map((r) => r.supplierName ?? r.supplierCode ?? ''));
    const invoiceNo = await askPrompt({
      title: `Mark ${list.length} row${list.length === 1 ? '' : 's'} as supplier invoiced`,
      body: suppliers.size > 1
        ? 'These rows are from more than one supplier. Each supplier normally sends its own invoice.'
        : `Type the invoice number ${[...suppliers][0] || 'the supplier'} sent for these units.`,
      placeholder: 'Supplier invoice no.',
      confirmLabel: 'Save',
      validate: (v) => (v.trim() ? null : 'Type the supplier invoice number.'),
    });
    if (!invoiceNo) return;
    mark.mutate({ keys: list.map((r) => r.key), supplierInvoiceNo: invoiceNo.trim() }, { onSuccess: () => setPicked(new Set()) });
  };

  const doClear = async (list: ConsignmentSoldRow[]) => {
    if (!(await askConfirm({
      title: `Clear the supplier invoice on ${list.length} row${list.length === 1 ? '' : 's'}?`,
      body: 'The rows go back to "To bill". The change is kept in the PC Receive history.',
      confirmLabel: 'Clear invoice',
      danger: true,
    }))) return;
    clear.mutate({ keys: list.map((r) => r.key) }, { onSuccess: () => setPicked(new Set()) });
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Consignment"
        title="Consignment Sold"
        actions={
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            {canClear && (
              <Button variant="secondary" size="sm" onClick={() => void doClear(pickedRows)} disabled={clear.isPending}>
                <Undo2 {...ICON} />
                <span>Clear Supplier Invoice</span>
              </Button>
            )}
            <Button variant="primary" size="sm" onClick={() => void doMark(pickedRows)} disabled={!canMark || mark.isPending}>
              <Receipt {...ICON} />
              <span>Mark Supplier Invoiced{pickedRows.length > 0 ? ` (${pickedRows.length})` : ''}</span>
            </Button>
          </div>
        }
      />

      <p className={styles.eyebrow}>
        {isLoading ? 'Loading…' : `${rows.length} sold consignment rows · ${fmtQty(data?.totals.toBill ?? 0)} units to bill · ${fmtQty(data?.totals.invoiced ?? 0)} units supplier invoiced`}
      </p>

      {error && !isLoading && (
        <div className={styles.bannerWarn}>
          <strong>Failed to load.</strong>{' '}
          {error instanceof Error ? error.message : 'Something went wrong.'}
        </div>
      )}

      <FilterPills
        options={STATUS_CHIPS.map((s) => ({ value: s.value as string, label: s.label }))}
        value={status}
        onChange={(v) => setStatus(v)}
      />

      <DataGridCompat<ConsignmentSoldRow>
        rows={rows}
        columns={columns}
        storageKey={STORAGE_KEY}
        exportName="Consignment Sold"
        rowKey={(r) => r.key}
        searchPlaceholder="Search supplier, PC order, receive, item, SO, DO, customer…"
        loadedSearchLimit={1000}
        groupBanner={false}
        selectable={{
          selectedKeys: picked,
          checkboxOnly: true,
          onToggle: (k) => setPicked((prev) => {
            const next = new Set(prev);
            if (next.has(k)) next.delete(k); else next.add(k);
            return next;
          }),
          onToggleAll: (keys, all) => setPicked(all ? new Set() : new Set(keys)),
          isDisabled: (k) => rows.find((r) => r.key === k)?.status === 'RETURNED',
        }}
        onRowDoubleClick={(r) => navigate(`/scm/delivery-orders/${r.deliveryOrderId}`)}
        rowStyle={(r) => (r.status === 'RETURNED' ? { opacity: 0.55, filter: 'grayscale(0.6)' } : undefined)}
        contextMenu={(r) => {
          const menu: Array<{ label?: string; onClick?: () => void; danger?: boolean; divider?: true }> = [
            { label: 'View Delivery Order', onClick: () => navigate(`/scm/delivery-orders/${r.deliveryOrderId}`) },
          ];
          if (r.receiveId) menu.push({ label: 'View PC Receive', onClick: () => navigate(`/scm/purchase-consignment-receives/${r.receiveId}`) });
          if (r.status === 'TO_BILL') {
            menu.push({ divider: true as const });
            menu.push({ label: 'Mark Supplier Invoiced', onClick: () => void doMark([r]) });
          }
          if (r.status === 'INVOICED') {
            menu.push({ divider: true as const });
            menu.push({ label: 'Clear Supplier Invoice', danger: true, onClick: () => void doClear([r]) });
          }
          return menu;
        }}
        isLoading={isLoading}
        emptyMessage="No consignment goods sold in this view yet."
      />
    </div>
  );
};
