import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Check, X } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { fmtDateOrDash, fmtMoneySen, fmtQty } from '../../../../shared/src/vendor/shared/format';
import { readConvertScope, UnrecognisedScopeNotice } from '../../lib/convertScope';
import {
  useCreatePiFromPcReceiveItems, useOutstandingPcReceiveItems, type OutstandingPcReceiveItem,
} from '../../vendor/scm/lib/consignment-sold-queries';
import { VariantDescription } from '../../vendor/scm/components/VariantDescription';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import styles from './SalesOrderDetail.module.css';
import { PageHeader } from '../../components/Layout';

const ICON = { size: 16, strokeWidth: 1.75 } as const;
const GRID = '24px minmax(110px, 1fr) minmax(180px, 2fr) 70px 60px 60px 70px minmax(120px, 1fr) 100px 80px 110px';
const HEADS = ['', 'Item Code', 'Description', 'Received', 'Sold', 'Billed', 'To Bill', 'Sold To', 'Sold Date', 'Bill Qty', 'Line Value'];

type BillPick = { picked: boolean; qty: number };

/** Quantity when a line is ticked, and its ceiling: sold and not billed yet (owner 2026-12-08: only sold units are billed). */
export const defaultBillQty = (l: Pick<OutstandingPcReceiveItem, 'toBill'>): number => l.toBill;

export const PurchaseInvoiceFromPcReceive = () => {
  const navigate = useNavigate();
  const notify = useNotify();
  const itemsQ = useOutstandingPcReceiveItems();
  const create = useCreatePiFromPcReceiveItems();
  const [searchParams] = useSearchParams();
  const scope = useMemo(() => readConvertScope('pcrToPi', searchParams, []), [searchParams]);
  const [picks, setPicks] = useState<Partial<Record<string, BillPick>>>({});
  const [supplierRef, setSupplierRef] = useState('');

  const allItems = useMemo(() => itemsQ.data?.items ?? [], [itemsQ.data]);
  const items = useMemo(
    () => (scope.keys.size === 0 ? allItems : allItems.filter((it) => scope.keys.has(it.receiveId))),
    [allItems, scope.keys],
  );
  const grouped = useMemo(() => {
    const byDoc = new Map<string, OutstandingPcReceiveItem[]>();
    for (const it of items) byDoc.set(it.receiveNumber, [...(byDoc.get(it.receiveNumber) ?? []), it]);
    return [...byDoc.entries()].map(([docNo, lines]) => ({ docNo, meta: lines[0]!, lines }));
  }, [items]);

  const pickedList = items.filter((it) => picks[it.receiveItemId]?.picked && (picks[it.receiveItemId]?.qty ?? 0) > 0);
  const firstPicked = pickedList.at(0);
  const activeSupplierId = firstPicked?.supplierId ?? null;
  const activeCurrency = firstPicked?.currency ?? null;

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

  const locked = (l: OutstandingPcReceiveItem) =>
    (activeSupplierId !== null && activeSupplierId !== l.supplierId) || (activeCurrency !== null && activeCurrency !== l.currency);
  const toggle = (l: OutstandingPcReceiveItem) => {
    if (locked(l)) return;
    setPicks((s) => ({ ...s, [l.receiveItemId]: s[l.receiveItemId]?.picked ? { picked: false, qty: 0 } : { picked: true, qty: defaultBillQty(l) } }));
  };
  const setQty = (l: OutstandingPcReceiveItem, qty: number) =>
    setPicks((s) => ({ ...s, [l.receiveItemId]: { picked: true, qty: Math.min(l.toBill, Math.max(0, Math.floor(qty))) } }));

  const total = pickedList.reduce((a, l) => a + (picks[l.receiveItemId]?.qty ?? 0) * l.unitPriceSen, 0);

  const onCreate = () => {
    if (pickedList.length === 0) { void notify({ title: 'Tick at least one line first.', tone: 'error' }); return; }
    create.mutate(
      { picks: pickedList.map((l) => ({ receiveItemId: l.receiveItemId, qty: picks[l.receiveItemId]!.qty })), supplierInvoiceRef: supplierRef.trim() || null },
      { onSuccess: (res) => navigate(`/scm/purchase-invoices/${res.id}`) },
    );
  };

  return (
    <div className="space-y-4">
      <PageHeader back
        eyebrow="Procurement"
        title="Bill a Consignment Receive"
        actions={
          <div className={styles.actions}>
            <Button variant="ghost" size="md" onClick={() => navigate('/scm/purchase-consignment-receives')}>
              <X {...ICON} /> Cancel
            </Button>
            <Button variant="primary" size="md" onClick={onCreate} disabled={pickedList.length === 0 || create.isPending} data-testid="pcr-create-pi">
              <Check {...ICON} />
              {create.isPending ? 'Creating...' : pickedList.length === 0 ? 'Pick at least 1 line' : `Create draft Purchase Invoice (${pickedList.length} line${pickedList.length === 1 ? '' : 's'})`}
            </Button>
          </div>
        }
      />
      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Consignment Receive Lines To Bill</h2>
          <span style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>
            {itemsQ.isLoading ? 'Loading...'
              : itemsQ.isError ? "We couldn't load the receive lines. Please refresh and try again."
              : items.length === 0 ? 'No receive line with sold units left to bill was found for the company you are working in. Open the receive and check its Sold / To Bill figures before treating this as nothing to bill.'
              : `${items.length} line${items.length === 1 ? '' : 's'} across ${grouped.length} receive${grouped.length === 1 ? '' : 's'}`}
          </span>
        </div>
        <div style={{ padding: '0 var(--space-4)' }}><UnrecognisedScopeNotice unknown={scope.unknown} /></div>
        {scope.keys.size > 0 && (
          <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-12)', padding: '0 var(--space-4) var(--space-2)' }}>
            Showing <strong>{scope.keys.size === 1 ? (grouped[0]?.docNo ?? 'this receive') : `${scope.keys.size} receives`}</strong> only.{' '}
            <Link to="/scm/purchase-invoices/from-pc-receive" style={{ color: 'var(--c-burnt)', textDecoration: 'underline' }}>Show all receives with units to bill</Link>
          </p>
        )}
        <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-13)', padding: '0 var(--space-4) var(--space-2)' }}>
          One purchase invoice covers one supplier. Only sold units are billed: each line bills its To Bill quantity (sold, not yet billed) or
          less, never twice. Create makes a draft: check it, then post it on the Purchase Invoice page. Cancelling that invoice frees these
          units again.
        </p>
        <div style={{ padding: '0 var(--space-4) var(--space-2)', display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
          <label htmlFor="pcr-supplier-ref" style={{ fontSize: 'var(--fs-13)' }}>Supplier invoice no.</label>
          <input id="pcr-supplier-ref" className={styles.fieldInput} value={supplierRef} maxLength={80}
            onChange={(e) => setSupplierRef(e.target.value)} style={{ maxWidth: 240 }} />
          {pickedList.length > 0 && <strong style={{ fontSize: 'var(--fs-13)' }}>Total {fmtMoneySen(total, activeCurrency ?? 'MYR')}</strong>}
        </div>
        <div className={styles.cardBody} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', overflowX: 'auto' }}>
          {grouped.map(({ docNo, meta, lines }) => {
            const off = locked(meta);
            return (
              <div key={docNo} data-testid="pcr-bill-group" style={{ border: '1px solid var(--line)', borderRadius: 'var(--radius-md)', background: 'var(--c-paper)', padding: 'var(--space-3) var(--space-4)', opacity: off ? 0.5 : 1, minWidth: 1000 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-2)', flexWrap: 'wrap' }}>
                  <strong>{docNo}</strong>
                  <span style={{ fontSize: 'var(--fs-13)', color: 'var(--fg-muted)' }}>
                    {[meta.supplierName || meta.supplierCode, meta.pcOrderNo, `Received ${fmtDateOrDash(meta.receivedAt)}`].filter(Boolean).join(' · ')}
                  </span>
                  {off && <span style={{ fontSize: 'var(--fs-12)', fontStyle: 'italic', color: 'var(--fg-soft)' }}>Different supplier or currency: clear your picks to bill this receive instead</span>}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: GRID, gap: 'var(--space-2)', fontSize: 'var(--fs-12)', textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--fg-soft)', padding: 'var(--space-2) 0', borderBottom: '1px solid var(--line)' }}>
                  {HEADS.map((h, i) => <div key={h || i} style={{ textAlign: i >= 3 && i <= 6 ? 'right' : undefined }}>{h}</div>)}
                </div>
                {lines.map((l) => {
                  const p = picks[l.receiveItemId];
                  const on = Boolean(p?.picked);
                  const qty = on ? p!.qty : defaultBillQty(l);
                  return (
                    <div key={l.receiveItemId} data-testid="pcr-bill-line" style={{ display: 'grid', gridTemplateColumns: GRID, gap: 'var(--space-2)', alignItems: 'center', padding: 'var(--space-2) 0', borderBottom: '1px solid var(--line)', background: on ? 'rgba(213, 90, 40, 0.04)' : 'transparent' }}>
                      <input type="checkbox" aria-label={`Bill ${l.itemCode}`} checked={on} disabled={off} onChange={() => toggle(l)} />
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-13)' }}>{l.itemCode}</span>
                      <div style={{ fontSize: 'var(--fs-13)' }}><VariantDescription itemCode={l.itemCode} itemGroup={l.itemGroup} variants={l.variants} description={l.description} /></div>
                      <span style={{ textAlign: 'right' }}>{fmtQty(l.received - l.returnedToSupplier)}</span>
                      <span style={{ textAlign: 'right' }}>{fmtQty(l.sold)}</span>
                      <span style={{ textAlign: 'right' }}>{fmtQty(l.billed)}</span>
                      <span style={{ textAlign: 'right', fontWeight: l.toBill > 0 ? 700 : 400 }}>{fmtQty(l.toBill)}</span>
                      <span style={{ fontSize: 'var(--fs-12)' }}>{l.soldTo.join(', ') || '-'}</span>
                      <span style={{ fontSize: 'var(--fs-12)' }}>{l.soldDates.map((d) => fmtDateOrDash(d)).join(', ') || '-'}</span>
                      <input type="number" min={0} max={l.toBill} step={1} aria-label={`Bill quantity ${l.itemCode}`}
                        value={on ? qty : ''} placeholder={String(defaultBillQty(l))} disabled={!on || off}
                        onChange={(e) => setQty(l, Number(e.target.value) || 0)}
                        className={styles.fieldInput} style={{ textAlign: 'right', padding: '4px 6px', fontSize: 'var(--fs-13)' }} />
                      <span style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-12)' }}>{fmtMoneySen(qty * l.unitPriceSen, l.currency)}</span>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
