import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { fmtMoneySen, fmtQty } from '../../../../shared/src/vendor/shared/format';
import { NumberInput } from '../../vendor/scm/components/NumberInput';
import { VariantDescription } from '../../vendor/scm/components/VariantDescription';
import { SearchInput } from '../Button';
import styles from '../../pages/scm-v2/SalesOrderDetail.module.css';

const ICON = { size: 16, strokeWidth: 1.75 } as const;
const BASE_COLS = ['24px', 'minmax(120px, 1fr)', 'minmax(200px, 2fr)', '90px'];
const TAIL_COLS = ['80px', '110px'];

/** How one source document's lines read in the bill picker (GRN -> PI, PC Receive -> PI). */
export type BillPickerAdapter<L> = {
  key: (l: L) => string;
  docNo: (l: L) => string;
  docMeta: (lines: readonly L[]) => string;
  itemCode: (l: L) => string;
  itemGroup: (l: L) => string | null;
  variants: (l: L) => unknown;
  description: (l: L) => string | null;
  remaining: (l: L) => number;
  unitPriceSen: (l: L) => number;
  currency: (l: L) => string;
  unavailable: (l: L) => string | null;
};

/** A column the source document adds between Remaining and Bill Qty. */
export type BillPickerColumn<L> = { head: string; width: string; align: 'left' | 'right'; cell: (l: L) => ReactNode };

export type BillPick = { picked: boolean; qty: number };

type Props<L> = {
  cardTitle: string;
  statusText: string;
  clearDisabled: boolean;
  onClear: () => void;
  notices: ReactNode;
  explanation: ReactNode;
  search: { value: string; onChange: (q: string) => void; placeholder: string; ariaLabel: string; hiddenPickCount: number; submitVerb: string };
  emptyState: ReactNode;
  lines: readonly L[];
  adapter: BillPickerAdapter<L>;
  remainingHead: string;
  extraColumns: ReadonlyArray<BillPickerColumn<L>>;
  picks: Partial<Record<string, BillPick>>;
  lockReason: (l: L) => string | null;
  onToggle: (l: L) => void;
  onToggleDoc: (lines: readonly L[], on: boolean) => void;
  onQty: (l: L, qty: number) => void;
  qtyProblem: (qty: number, left: number) => string | null;
  lineAriaLabels: boolean;
};

const FIRST_DOCS = 40;

type BillDocProps<L> = Pick<Props<L>, 'adapter' | 'remainingHead' | 'extraColumns' | 'picks' | 'onToggle' | 'onToggleDoc' | 'onQty' | 'qtyProblem' | 'lineAriaLabels'> & {
  docNo: string;
  lines: readonly L[];
  grid: string;
  lock: string | null;
};

/** True when a document would be drawn exactly as it already is: only the ticks on its own lines count. */
export function sameBillDoc<L>(was: BillDocProps<L>, now: BillDocProps<L>): boolean {
  return was.docNo === now.docNo && was.grid === now.grid && was.lock === now.lock
    && was.adapter === now.adapter && was.remainingHead === now.remainingHead && was.extraColumns === now.extraColumns
    && was.onToggle === now.onToggle && was.onToggleDoc === now.onToggleDoc && was.onQty === now.onQty
    && was.qtyProblem === now.qtyProblem && was.lineAriaLabels === now.lineAriaLabels
    && was.lines.length === now.lines.length
    && now.lines.every((l, i) => l === was.lines[i] && was.picks[now.adapter.key(l)] === now.picks[now.adapter.key(l)]);
}

function BillDocCard<L>(p: BillDocProps<L>) {
  const { adapter: a, docNo, lines, grid, lock } = p;
  const meta = lines[0]!;
  const usable = lines.filter((l) => a.unavailable(l) === null);
  const docUnavailable = usable.length === 0 ? a.unavailable(meta) : null;
  const off = lock !== null || docUnavailable !== null;
  const allPicked = usable.length > 0 && usable.every((l) => p.picks[a.key(l)]?.picked);
  return (
    <div data-testid="bill-picker-doc" style={{
      border: '1px solid var(--line)', borderRadius: 'var(--radius-md)', background: 'var(--c-paper)',
      padding: 'var(--space-3) var(--space-4)', opacity: off ? 0.5 : 1,
      minWidth: p.extraColumns.length > 0 ? 900 : undefined,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-2)', flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: off ? 'not-allowed' : 'pointer' }}>
          <input type="checkbox" checked={allPicked} disabled={off} onChange={() => p.onToggleDoc(usable, !allPicked)} />
          <strong>{docNo}</strong>
        </label>
        <span style={{ fontSize: 'var(--fs-13)', color: 'var(--fg-muted)' }}>{a.docMeta(lines)}</span>
        {(lock ?? docUnavailable) && (
          <span data-testid="bill-picker-doc-note" style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-soft)', fontStyle: 'italic' }}>{lock ?? docUnavailable}</span>
        )}
      </div>
      <div data-testid="bill-picker-head" style={{
        display: 'grid', gridTemplateColumns: grid, gap: 'var(--space-2)', alignItems: 'center',
        fontSize: 'var(--fs-12)', fontFamily: 'var(--font-button)', textTransform: 'uppercase', letterSpacing: '0.08em',
        color: 'var(--fg-soft)', padding: 'var(--space-2) 0', borderBottom: '1px solid var(--line)',
      }}>
        <div></div>
        <div>Item Code</div>
        <div>Description</div>
        <div style={{ textAlign: 'right' }}>{p.remainingHead}</div>
        {p.extraColumns.map((c) => <div key={c.head} style={{ textAlign: c.align }}>{c.head}</div>)}
        <div style={{ textAlign: 'right' }}>Bill Qty</div>
        <div style={{ textAlign: 'right' }}>Line Value</div>
      </div>
      {lines.map((l) => {
        const k = a.key(l);
        const pick = p.picks[k];
        const on = Boolean(pick?.picked);
        const remaining = a.remaining(l);
        const qty = on ? pick!.qty : remaining;
        const why = a.unavailable(l);
        const lineOff = off || why !== null;
        const code = a.itemCode(l);
        const problem = on && why === null ? p.qtyProblem(qty, remaining) : null;
        return (
          <div key={k} data-testid="bill-picker-line" style={{
            display: 'grid', gridTemplateColumns: grid, gap: 'var(--space-2)', alignItems: 'center',
            padding: 'var(--space-2) 0', borderBottom: '1px solid var(--line)',
            background: on ? 'rgba(213, 90, 40, 0.04)' : 'transparent', opacity: why !== null && !off ? 0.5 : 1,
          }}>
            <input type="checkbox" checked={on} disabled={lineOff} onChange={() => p.onToggle(l)}
              aria-label={p.lineAriaLabels ? `Bill ${code}` : undefined} />
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-13)' }}>{code}</span>
            <div style={{ fontSize: 'var(--fs-13)' }}>
              <VariantDescription itemCode={code} itemGroup={a.itemGroup(l)} variants={a.variants(l)} description={a.description(l)} />
            </div>
            <span style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-13)' }}>{fmtQty(remaining)}</span>
            {p.extraColumns.map((c) => <span key={c.head} style={{ textAlign: c.align, fontSize: 'var(--fs-12)' }}>{c.cell(l)}</span>)}
            {why !== null ? (
              <span style={{ textAlign: 'right', fontSize: 'var(--fs-12)', fontStyle: 'italic', color: 'var(--fg-soft)' }}>{why}</span>
            ) : (
              <div>
                <NumberInput
                  sign="unsigned" decimal
                  value={on ? qty : null} placeholder={String(remaining)}
                  aria-label={`Bill quantity ${code}`}
                  title={problem ?? undefined}
                  onValueChange={(n) => p.onQty(l, n ?? 0)}
                  disabled={!on || lineOff}
                  className={styles.fieldInput}
                  style={{ textAlign: 'right', padding: '4px 6px', fontSize: 'var(--fs-13)', ...(problem ? { borderColor: 'var(--c-festive-b)', color: 'var(--c-festive-b)' } : null) }}
                />
                {problem && <span role="alert" style={{ display: 'block', fontSize: 'var(--fs-12)', color: 'var(--c-festive-b)' }}>{problem}</span>}
              </div>
            )}
            <span style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-12)' }}>
              {fmtMoneySen((why !== null ? 0 : qty) * a.unitPriceSen(l), a.currency(l))}
            </span>
          </div>
        );
      })}
    </div>
  );
}

const BillDoc = memo(BillDocCard, sameBillDoc) as typeof BillDocCard;

/**
 * The one "Bill a ..." picker: source documents grouped with a tick-all box,
 * their lines with Remaining, Bill Qty and Line Value. GRN -> PI and
 * PC Receive -> PI both render this, each through its adapter.
 */
export function BillDocPicker<L>(p: Props<L>) {
  const a = p.adapter;
  const grid = [...BASE_COLS, ...p.extraColumns.map((c) => c.width), ...TAIL_COLS].join(' ');
  const groups = useMemo(() => {
    const out: Array<{ docNo: string; lines: L[] }> = [];
    const byDoc = new Map<string, L[]>();
    for (const l of p.lines) {
      const d = a.docNo(l);
      let g = byDoc.get(d);
      if (!g) { g = []; byDoc.set(d, g); out.push({ docNo: d, lines: g }); }
      g.push(l);
    }
    return out;
  }, [p.lines, a]);

  const [all, setAll] = useState(false);
  const waiting = !all && groups.length > FIRST_DOCS;
  useEffect(() => { if (waiting) startTransition(() => setAll(true)); }, [waiting]);

  const live = useRef(p);
  useEffect(() => { live.current = p; });
  const onToggle = useCallback((l: L) => live.current.onToggle(l), []);
  const onToggleDoc = useCallback((lines: readonly L[], on: boolean) => live.current.onToggleDoc(lines, on), []);
  const onQty = useCallback((l: L, qty: number) => live.current.onQty(l, qty), []);
  return (
    <section className={styles.card} data-testid="bill-picker">
      <div className={styles.cardHeader} style={{ flexWrap: 'wrap', gap: 'var(--space-2)' }}>
        <h2 className={styles.cardTitle}>{p.cardTitle}</h2>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          <Button variant="ghost" size="sm" onClick={p.onClear} disabled={p.clearDisabled}>
            <X {...ICON} /> Clear picks
          </Button>
          <span style={{ fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }} data-testid="bill-picker-status">{p.statusText}</span>
        </div>
      </div>
      {p.notices}
      <p style={{ color: 'var(--fg-muted)', fontSize: 'var(--fs-13)', padding: '0 var(--space-4) var(--space-2)' }}>{p.explanation}</p>
      <div style={{ padding: 'var(--space-2) var(--space-4) 0' }}>
        <SearchInput
          value={p.search.value}
          onChange={p.search.onChange}
          placeholder={p.search.placeholder}
          aria-label={p.search.ariaLabel}
          leadingIcon={<Search size={14} strokeWidth={1.75} />}
          inputClassName="!pl-8"
        />
        {p.search.hiddenPickCount > 0 && (
          <p style={{ margin: 'var(--space-1) 0 0', fontSize: 'var(--fs-12)', color: 'var(--c-burnt)' }}>
            {`${p.search.hiddenPickCount} ticked line${p.search.hiddenPickCount === 1 ? '' : 's'} hidden by this search will still go forward when you ${p.search.submitVerb}.`}
          </p>
        )}
      </div>
      <div className={styles.cardBody} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', overflowX: 'auto' }}>
        {groups.length === 0 && p.emptyState}
        {(all ? groups : groups.slice(0, FIRST_DOCS)).map(({ docNo, lines }) => (
          <BillDoc key={docNo} docNo={docNo} lines={lines} grid={grid} lock={p.lockReason(lines[0]!)}
            adapter={a} remainingHead={p.remainingHead} extraColumns={p.extraColumns} picks={p.picks}
            onToggle={onToggle} onToggleDoc={onToggleDoc} onQty={onQty}
            qtyProblem={p.qtyProblem} lineAriaLabels={p.lineAriaLabels} />
        ))}
      </div>
    </section>
  );
}
