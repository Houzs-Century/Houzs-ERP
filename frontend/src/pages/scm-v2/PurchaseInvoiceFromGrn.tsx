
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { writeScmHandoff } from '../../lib/scmHandoffStorage';
import { billQtyProblem } from '../../lib/typedQty';
import { readConvertScope, UnrecognisedScopeNotice } from '../../lib/convertScope';
import { ArrowRight, X } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { fmtDateOrDash } from '../../../../shared/src/vendor/shared/format';
import {
  useOutstandingGrnItems,
  type OutstandingGrnItem,
} from '../../vendor/scm/lib/suppliers-queries';
import { filterOutstandingGrnLines, notePoLabel } from '../../vendor/scm/lib/outstanding-grn-search';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import styles from './SalesOrderDetail.module.css';
import { PageHeader } from '../../components/Layout';
import { BillDocPicker, type BillPickerAdapter, type BillPickerColumn } from '../../components/scm-v2/BillDocPicker';

const ICON = { size: 16, strokeWidth: 1.75 } as const;

/** A GRN line in the shared bill picker. */
export const GRN_BILL_ADAPTER: BillPickerAdapter<OutstandingGrnItem> = {
  key: (l) => l.grnItemId,
  docNo: (l) => l.grnDocNo,
  docMeta: (lines) => [lines[0]!.supplierName || lines[0]!.supplierCode, notePoLabel([...lines]), `Received ${fmtDateOrDash(lines[0]!.receivedAt)}`].filter(Boolean).join(' · '),
  itemCode: (l) => l.itemCode,
  itemGroup: (l) => l.itemGroup,
  variants: (l) => l.variants,
  description: (l) => l.description,
  remaining: (l) => l.remaining,
  unitPriceSen: (l) => l.unitPriceSen,
  currency: () => 'MYR',
  unavailable: () => null,
};

const NO_EXTRA_COLUMNS: BillPickerColumn<OutstandingGrnItem>[] = [];

export const PurchaseInvoiceFromGrn = () => {
  const navigate = useNavigate();
  const itemsQ   = useOutstandingGrnItems();
  const notify   = useNotify();

  const [picks, setPicks] = useState<Record<string, { picked: boolean; qty: number }>>({});

  const [searchParams, setSearchParams] = useSearchParams();
  const scope = useMemo(
    () => readConvertScope('grnToPi', searchParams, ['q']),
    [searchParams],
  );

  const allItems = useMemo(() => itemsQ.data?.items ?? [], [itemsQ.data]);
  const items = useMemo(
    () => (scope.keys.size === 0 ? allItems : allItems.filter((it) => scope.keys.has(it.grnId))),
    [allItems, scope.keys],
  );

  /* Search (owner 2026-09-14) narrows what is SHOWN, nothing else. The supplier
     and currency locks, the primary note and the Continue count still read
     `items`, so a ticked line the search hides is still carried forward — the
     hint under the box says so. `q` is in the URL like every list's search, so
     Back from the review screen returns to the same narrowed list. */
  const query = searchParams.get('q') ?? '';
  const setQuery = (q: string) => {
    const next = new URLSearchParams(searchParams);
    if (q.trim()) next.set('q', q); else next.delete('q');
    setSearchParams(next, { replace: true });
  };
  const visibleItems = useMemo(() => filterOutstandingGrnLines(items, query), [items, query]);

  const grouped = useMemo(() => {
    const byDoc = new Map<string, { meta: OutstandingGrnItem; lines: OutstandingGrnItem[] }>();
    for (const it of visibleItems) {
      const cur = byDoc.get(it.grnDocNo);
      if (cur) cur.lines.push(it);
      else byDoc.set(it.grnDocNo, { meta: it, lines: [it] });
    }
    return [...byDoc.entries()].map(([docNo, { meta, lines }]) => ({ docNo, meta, lines }));
  }, [visibleItems]);

  /* The SUPPLIER currently being billed = the supplier of the first ticked
     line. One supplier invoice may cover SEVERAL of that supplier's notes
     (owner 2026-08-06), so notes no longer lock each other — only lines from a
     DIFFERENT supplier are locked out, because a PI is one supplier's bill.
     activeGrnId stays as the PRIMARY note ref carried to the review screen. */
  const activeSupplierId = useMemo(() => {
    for (const it of items) {
      const p = picks[it.grnItemId];
      if (p?.picked && p.qty > 0) return it.supplierId;
    }
    return null;
  }, [picks, items]);

  const fxKeyOf = (it: OutstandingGrnItem) => `${it.currency ?? 'MYR'}|${it.exchangeRate ?? 1}`;
  const activeFxKey = useMemo(() => {
    for (const it of items) {
      const p = picks[it.grnItemId];
      if (p?.picked && p.qty > 0) return fxKeyOf(it);
    }
    return null;
  }, [picks, items]);

  const activeGrnId = useMemo(() => {
    for (const it of items) {
      const p = picks[it.grnItemId];
      if (p?.picked && p.qty > 0) return it.grnId;
    }
    return null;
  }, [picks, items]);

  const pickedGrnIds = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) {
      const p = picks[it.grnItemId];
      if (p?.picked && p.qty > 0) set.add(it.grnId);
    }
    return [...set];
  }, [picks, items]);

  const togglePick = (it: OutstandingGrnItem) => {
    if (activeSupplierId && activeSupplierId !== it.supplierId) return;
    if (activeFxKey && activeFxKey !== fxKeyOf(it)) return;
    setPicks((s) => ({
      ...s,
      [it.grnItemId]: s[it.grnItemId]?.picked
        ? { picked: false, qty: 0 }
        : { picked: true, qty: s[it.grnItemId]?.qty || it.remaining },
    }));
  };

  const setQty = (it: OutstandingGrnItem, qty: number) =>
    setPicks((s) => ({ ...s, [it.grnItemId]: { picked: true, qty } }));

  const toggleAllInGrn = (lines: OutstandingGrnItem[], on: boolean) =>
    setPicks((s) => {
      const next = { ...s };
      for (const l of lines) next[l.grnItemId] = on ? { picked: true, qty: l.remaining } : { picked: false, qty: 0 };
      return next;
    });

  const clearAll = () => setPicks({});

  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current) return;
    if (scope.keys.size === 0) return;
    if (itemsQ.isLoading) return;
    prefilled.current = true;
    const mine = items.filter((it) => it.remaining > 0);
    const first = mine[0];
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- mine[0] is typed non-optional without noUncheckedIndexedAccess; an empty scope match is real
    if (!first) return;
    const fxLock = fxKeyOf(first);
    setPicks(() => {
      const next: Record<string, { picked: boolean; qty: number }> = {};
      for (const l of mine) {
        if (l.supplierId !== first.supplierId) continue;
        if (fxKeyOf(l) !== fxLock) continue;
        next[l.grnItemId] = { picked: true, qty: l.remaining };
      }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fxKeyOf is a pure formatter over the row already in `items`
  }, [items, itemsQ.isLoading, scope.keys]);

  const picked = Object.entries(picks).filter(([, v]) => v.picked && v.qty > 0);
  const pickedCount = picked.length;
  const qtyProblems = picked.flatMap(([grnItemId, v]) => {
    const line = allItems.find((it) => it.grnItemId === grnItemId);
    const problem = line ? billQtyProblem(v.qty, line.remaining) : null;
    return line && problem ? [{ line, problem }] : [];
  });
  const visibleIds = new Set(visibleItems.map((it) => it.grnItemId));
  const hiddenPickCount = picked.filter(([grnItemId]) => !visibleIds.has(grnItemId)).length;

  const onContinue = () => {
    if (pickedCount === 0 || !activeGrnId) { notify({ title: 'Tick at least one line first.', tone: 'error' }); return; }
    if (qtyProblems.length > 0) { void notify({ title: 'Fix the red quantities', body: qtyProblems.map(({ line, problem }) => `${line.grnDocNo} · ${line.itemCode}: ${problem}`).join(' '), tone: 'error' }); return; }
    const stash = picked.map(([grnItemId, v]) => ({ grnItemId, qty: v.qty }));
    if (!writeScmHandoff('piFromGrnPicks', stash)) {
      notify({ title: 'Unable to continue', body: 'This browser could not safely store your picked lines. Your selection is still here; free some browser storage and try again.', tone: 'error' });
      return;
    }
    const extra = pickedGrnIds.length > 1 ? `&grnIds=${encodeURIComponent(pickedGrnIds.join(','))}` : '';
    navigate(`/scm/purchase-invoices/new?grnId=${encodeURIComponent(activeGrnId)}${extra}&fromPicks=1`);
  };

  const statusText = (
    /* The ternary went loading → empty with no error arm, so a failed
                  read announced that every posted GRN had already been invoiced
                  — the opposite of the truth, and revenue goes unbilled on it.

                  AND THE EMPTY ARM SAID THE SAME THING (owner 2026-08-17). On
                  the purchase side that sentence is the expensive one: an
                  operator who believes a note is fully invoiced stops looking,
                  and the unlinked-line defect means a receipt can read as
                  outstanding while a PI already billed it — the two errors point
                  opposite ways and both end in a supplier paid wrong. An empty
                  read establishes nothing: scopeToCompany fails closed
                  (scm/lib/companyScope.ts -> .in('company_id', []) returns []
                  with error: null), PostgREST truncates at db-max-rows in
                  silence, and a swallowed read error is shaped like an empty
                  one. Say what was searched; let the note's own balance say
                  what is true. */
    itemsQ.isLoading ? 'Loading…'
      : itemsQ.isError ? "We couldn't load the outstanding lines — please refresh and try again."
      : items.length === 0 ? (allItems.length > 0
          ? `None of the ${allItems.length} outstanding line(s) that loaded belong to the note you came from — use “Show all outstanding notes” to see the rest.`
          : 'This search came back with no outstanding GRN lines. That is not the same as every posted note having been billed — the list only covers the company you are working in, and notes it cannot see look identical to notes that are done. Open the goods-received note and check its invoiced balance before treating this as nothing left to bill.')
      : `${visibleItems.length === items.length ? '' : `${visibleItems.length} of `}${items.length} line${items.length === 1 ? '' : 's'} across ${grouped.length} GRN${grouped.length === 1 ? '' : 's'}`
  );

  return (
    <div className="space-y-4">
      <PageHeader back
        eyebrow="Procurement"
        title="Bill a Goods-Received Note"
        actions={
          <div className={styles.actions}>
            <Button variant="ghost" size="md" onClick={() => navigate('/scm/purchase-invoices')}>
              <X {...ICON} /> Cancel
            </Button>
            <Button
              variant="primary" size="md"
              onClick={onContinue}
              disabled={pickedCount === 0 || qtyProblems.length > 0}
            >
              <ArrowRight {...ICON} />
              {pickedCount === 0
                ? 'Pick at least 1 line'
                : qtyProblems.length > 0
                  ? 'Fix the red quantities'
                  : `Continue with ${pickedCount} line${pickedCount === 1 ? '' : 's'}`}
            </Button>
          </div>
        }
      />

      <BillDocPicker
        cardTitle="Outstanding GRN Lines"
        statusText={statusText}
        clearDisabled={Object.keys(picks).length === 0}
        onClear={clearAll}
        notices={
          <>
            <div style={{ padding: '0 var(--space-4)' }}>
              <UnrecognisedScopeNotice unknown={scope.unknown} />
            </div>
            {itemsQ.data?.truncated && (
              <p role="alert" style={{ color: 'var(--c-burnt)', fontSize: 'var(--fs-12)', padding: '0 var(--space-4) var(--space-2)' }}>
                This list is not complete: the server stopped reading goods-received notes at its limit, so some notes with lines still to bill are missing here and from the search.
              </p>
            )}
            {scope.keys.size > 0 && (
              <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-12)', padding: '0 var(--space-4) var(--space-2)' }}>
                Showing{' '}
                <strong>
                  {scope.keys.size === 1
                    ? (items.length > 0 ? items[0].grnDocNo : 'this note')
                    : `${scope.keys.size} notes`}
                </strong>{' '}
                only.{' '}
                <Link to="/scm/purchase-invoices/from-grn" style={{ color: 'var(--c-burnt)', textDecoration: 'underline' }}>
                  Show all outstanding notes
                </Link>
              </p>
            )}
          </>
        }
        explanation={
          <>
            One purchase invoice covers one supplier — tick lines from as many of that supplier&rsquo;s notes as the
            invoice bills, then Continue to review. Nothing is invoiced until you click Create on the next screen.
            {pickedGrnIds.length > 1 && (
              <strong style={{ color: 'var(--c-burnt)' }}> Billing {pickedGrnIds.length} notes as one invoice.</strong>
            )}
          </>
        }
        search={{ value: query, onChange: setQuery, placeholder: 'Search GRN, supplier, PO, item…', ariaLabel: 'Search outstanding GRN lines', hiddenPickCount, submitVerb: 'Continue' }}
        emptyState={itemsQ.isLoading ? null : items.length > 0 ? (
          <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-13)' }}>
            No outstanding line matches &ldquo;{query.trim()}&rdquo;.{' '}
            <button
              type="button"
              onClick={() => setQuery('')}
              style={{ background: 'none', border: 0, padding: 0, font: 'inherit', cursor: 'pointer', color: 'var(--c-burnt)', textDecoration: 'underline' }}
            >
              Clear the search
            </button>
          </p>
        ) : (
          <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-13)' }}>
            Once a GRN is posted (and not yet fully invoiced), its lines will show up here.
          </p>
        )}
        lines={visibleItems}
        adapter={GRN_BILL_ADAPTER}
        remainingHead="Remaining"
        extraColumns={NO_EXTRA_COLUMNS}
        picks={picks}
        lockReason={(meta) => (activeSupplierId && activeSupplierId !== meta.supplierId
          ? 'Different supplier — clear your picks to bill this note instead'
          : activeFxKey && activeFxKey !== fxKeyOf(meta)
            ? 'Different currency — clear your picks to bill this note instead'
            : null)}
        onToggle={togglePick}
        onToggleDoc={(lines, on) => toggleAllInGrn([...lines], on)}
        onQty={setQty}
        qtyProblem={billQtyProblem}
        lineAriaLabels={false}
      />
    </div>
  );
};
