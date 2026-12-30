import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, X } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { fmtDateOrDash, fmtMoneySen, fmtQty } from '../../../../shared/src/vendor/shared/format';
import { readConvertScope, UnrecognisedScopeNotice } from '../../lib/convertScope';
import {
  useCreatePiFromPcReceiveItems, useOutstandingPcReceiveItems, type OutstandingPcReceiveItem,
} from '../../vendor/scm/lib/consignment-sold-queries';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { billQtyProblem } from '../../lib/typedQty';
import { BillDocPicker, type BillPick, type BillPickerAdapter, type BillPickerColumn } from '../../components/scm-v2/BillDocPicker';
import styles from './SalesOrderDetail.module.css';
import { PageHeader } from '../../components/Layout';

const ICON = { size: 16, strokeWidth: 1.75 } as const;

/** Quantity when a line is ticked, and its ceiling: sold and not billed yet (owner 2026-12-08: only sold units are billed). */
export const defaultBillQty = (l: Pick<OutstandingPcReceiveItem, 'toBill'>): number => l.toBill;

/** What a receive line with nothing to bill says, greyed, in place of its Bill Qty. */
export const nothingToBillReason = (l: Pick<OutstandingPcReceiveItem, 'sold' | 'toBill'>): string | null =>
  l.toBill > 0 ? null : l.sold > 0 ? 'Already billed' : 'Nothing sold yet';

/** A PC Receive line in the shared bill picker (the GRN -> PI picker's layout). */
export const PCR_BILL_ADAPTER: BillPickerAdapter<OutstandingPcReceiveItem> = {
  key: (l) => l.receiveItemId,
  docNo: (l) => l.receiveNumber,
  docMeta: (lines) => [lines[0]!.supplierName || lines[0]!.supplierCode, lines[0]!.pcOrderNo, `Received ${fmtDateOrDash(lines[0]!.receivedAt)}`].filter(Boolean).join(' · '),
  itemCode: (l) => l.itemCode,
  itemGroup: (l) => l.itemGroup,
  variants: (l) => l.variants,
  description: (l) => l.description,
  remaining: (l) => l.toBill,
  unitPriceSen: (l) => l.unitPriceSen,
  currency: (l) => l.currency,
  unavailable: nothingToBillReason,
};

const PCR_COLUMNS: ReadonlyArray<BillPickerColumn<OutstandingPcReceiveItem>> = [
  { head: 'Received', width: '70px', align: 'right', cell: (l) => fmtQty(l.received - l.returnedToSupplier) },
  { head: 'Sold', width: '60px', align: 'right', cell: (l) => fmtQty(l.sold) },
  { head: 'Billed', width: '60px', align: 'right', cell: (l) => fmtQty(l.billed) },
  { head: 'Sold To', width: 'minmax(110px, 1fr)', align: 'left', cell: (l) => l.soldTo.join(', ') || '-' },
  { head: 'Sold Date', width: '90px', align: 'left', cell: (l) => l.soldDates.map((d) => fmtDateOrDash(d)).join(', ') || '-' },
];

const matches = (l: OutstandingPcReceiveItem, q: string): boolean => {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return [l.receiveNumber, l.pcOrderNo, l.supplierName, l.supplierCode, l.itemCode, l.description, ...l.soldTo]
    .some((x) => (x ?? '').toLowerCase().includes(needle));
};

export const PurchaseInvoiceFromPcReceive = () => {
  const navigate = useNavigate();
  const notify = useNotify();
  const itemsQ = useOutstandingPcReceiveItems();
  const create = useCreatePiFromPcReceiveItems();
  const [searchParams, setSearchParams] = useSearchParams();
  const scope = useMemo(() => readConvertScope('pcrToPi', searchParams, ['q']), [searchParams]);
  const [picks, setPicks] = useState<Partial<Record<string, BillPick>>>({});
  const [supplierRef, setSupplierRef] = useState('');

  const allItems = useMemo(() => itemsQ.data?.items ?? [], [itemsQ.data]);
  const items = useMemo(
    () => (scope.keys.size === 0 ? allItems : allItems.filter((it) => scope.keys.has(it.receiveId))),
    [allItems, scope.keys],
  );
  const query = searchParams.get('q') ?? '';
  const setQuery = (q: string) => {
    const next = new URLSearchParams(searchParams);
    if (q.trim()) next.set('q', q); else next.delete('q');
    setSearchParams(next, { replace: true });
  };
  const visibleItems = useMemo(() => items.filter((l) => matches(l, query)), [items, query]);
  const receiveCount = new Set(visibleItems.map((l) => l.receiveId)).size;

  const pickedList = items.filter((it) => picks[it.receiveItemId]?.picked && (picks[it.receiveItemId]?.qty ?? 0) > 0);
  const firstPicked = pickedList.at(0);
  const activeSupplierId = firstPicked?.supplierId ?? null;
  const activeCurrency = firstPicked?.currency ?? null;
  const visibleIds = new Set(visibleItems.map((l) => l.receiveItemId));
  const hiddenPickCount = pickedList.filter((l) => !visibleIds.has(l.receiveItemId)).length;
  const toBillLines = items.filter((l) => l.toBill > 0).length;

  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || scope.keys.size === 0 || itemsQ.isLoading) return;
    prefilled.current = true;
    const first = items.find((l) => l.toBill > 0);
    if (!first) return;
    const next: Record<string, BillPick> = {};
    for (const l of items) {
      if (l.toBill > 0 && l.supplierId === first.supplierId && l.currency === first.currency) next[l.receiveItemId] = { picked: true, qty: l.toBill };
    }
    setPicks(next);
  }, [items, itemsQ.isLoading, scope.keys]);

  const lockReason = (l: OutstandingPcReceiveItem): string | null =>
    activeSupplierId !== null && activeSupplierId !== l.supplierId ? 'Different supplier — clear your picks to bill this receive instead'
      : activeCurrency !== null && activeCurrency !== l.currency ? 'Different currency — clear your picks to bill this receive instead'
        : null;
  const toggle = (l: OutstandingPcReceiveItem) => {
    if (lockReason(l) !== null || l.toBill <= 0) return;
    setPicks((s) => ({ ...s, [l.receiveItemId]: s[l.receiveItemId]?.picked ? { picked: false, qty: 0 } : { picked: true, qty: defaultBillQty(l) } }));
  };
  const toggleDoc = (lines: readonly OutstandingPcReceiveItem[], on: boolean) =>
    setPicks((s) => {
      const next = { ...s };
      for (const l of lines) if (l.toBill > 0) next[l.receiveItemId] = on ? { picked: true, qty: l.toBill } : { picked: false, qty: 0 };
      return next;
    });
  const setQty = (l: OutstandingPcReceiveItem, qty: number) =>
    setPicks((s) => ({ ...s, [l.receiveItemId]: { picked: true, qty } }));

  const hasQtyProblem = pickedList.some((l) => billQtyProblem(picks[l.receiveItemId]!.qty, l.toBill) !== null);
  const total = pickedList.reduce((a, l) => a + (picks[l.receiveItemId]?.qty ?? 0) * l.unitPriceSen, 0);

  const onCreate = () => {
    if (pickedList.length === 0) { void notify({ title: 'Tick at least one line first.', tone: 'error' }); return; }
    create.mutate(
      { picks: pickedList.map((l) => ({ receiveItemId: l.receiveItemId, qty: picks[l.receiveItemId]!.qty })), supplierInvoiceRef: supplierRef.trim() || null },
      { onSuccess: (res) => navigate(`/scm/purchase-invoices/${res.id}`) },
    );
  };

  const statusText = itemsQ.isLoading ? 'Loading…'
    : itemsQ.isError ? "We couldn't load the receive lines — please refresh and try again."
    : items.length === 0 ? 'This search came back with no PC Receive lines for the company you are working in. Open the receive and check its Sold / To Bill figures before treating it as nothing to bill.'
    : `${visibleItems.length === items.length ? '' : `${visibleItems.length} of `}${items.length} line${items.length === 1 ? '' : 's'} across ${receiveCount} receive${receiveCount === 1 ? '' : 's'} · ${toBillLines} with units to bill`;

  return (
    <div className="space-y-4">
      <PageHeader back
        eyebrow="Procurement"
        title="Bill a Consignment Receive"
        actions={
          <div className={styles.actions}>
            <Button variant="ghost" size="md" onClick={() => navigate('/scm/purchase-invoices')}>
              <X {...ICON} /> Cancel
            </Button>
            <Button variant="primary" size="md" onClick={onCreate} disabled={pickedList.length === 0 || create.isPending || hasQtyProblem} data-testid="pcr-create-pi">
              <ArrowRight {...ICON} />
              {create.isPending ? 'Creating…' : pickedList.length === 0 ? 'Pick at least 1 line' : `Create draft Purchase Invoice (${pickedList.length} line${pickedList.length === 1 ? '' : 's'})`}
            </Button>
          </div>
        }
      />
      <BillDocPicker
        cardTitle="Outstanding Consignment Receive Lines"
        statusText={statusText}
        clearDisabled={Object.keys(picks).length === 0}
        onClear={() => setPicks({})}
        notices={
          <>
            <div style={{ padding: '0 var(--space-4)' }}><UnrecognisedScopeNotice unknown={scope.unknown} /></div>
            {scope.keys.size > 0 && (
              <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-12)', padding: '0 var(--space-4) var(--space-2)' }}>
                Showing <strong>{scope.keys.size === 1 ? (items.at(0)?.receiveNumber ?? 'this receive') : `${scope.keys.size} receives`}</strong> only.{' '}
                <Link to="/scm/purchase-invoices/from-pc-receive" style={{ color: 'var(--c-burnt)', textDecoration: 'underline' }}>Show all receives</Link>
              </p>
            )}
          </>
        }
        explanation={
          <>
            One purchase invoice covers one supplier — tick the sold lines the supplier&rsquo;s invoice bills. Only sold units are billed,
            never twice; a receive with nothing sold shows greyed. Create makes a draft Purchase Invoice to check and post; cancelling it
            frees these units again.
            <span style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center', marginTop: 'var(--space-2)' }}>
              <label htmlFor="pcr-supplier-ref" style={{ whiteSpace: 'nowrap' }}>Supplier invoice no.</label>
              <input id="pcr-supplier-ref" className={styles.fieldInput} value={supplierRef} maxLength={80}
                onChange={(e) => setSupplierRef(e.target.value)} style={{ maxWidth: 200 }} />
              {pickedList.length > 0 && <strong data-testid="pcr-bill-total">Total {fmtMoneySen(total, activeCurrency ?? 'MYR')}</strong>}
            </span>
          </>
        }
        search={{ value: query, onChange: setQuery, placeholder: 'Search receive, supplier, PC order, item, SO…', ariaLabel: 'Search consignment receive lines', hiddenPickCount, submitVerb: 'Create' }}
        emptyState={itemsQ.isLoading ? null : items.length > 0 ? (
          <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-13)' }}>
            No receive line matches &ldquo;{query.trim()}&rdquo;.{' '}
            <button type="button" onClick={() => setQuery('')}
              style={{ background: 'none', border: 0, padding: 0, font: 'inherit', cursor: 'pointer', color: 'var(--c-burnt)', textDecoration: 'underline' }}>
              Clear the search
            </button>
          </p>
        ) : (
          <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-13)' }}>
            Once a PC Receive is posted, its lines show here; a line can be billed once its units are sold.
          </p>
        )}
        lines={visibleItems}
        adapter={PCR_BILL_ADAPTER}
        remainingHead="To Bill"
        extraColumns={PCR_COLUMNS}
        picks={picks}
        lockReason={lockReason}
        onToggle={toggle}
        onToggleDoc={toggleDoc}
        onQty={setQty}
        qtyProblem={billQtyProblem}
        lineAriaLabels
      />
    </div>
  );
};
