import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '../../lib/utils';
import { ReleaseStockDialog } from '../../vendor/scm/components/ReleaseStockDialog';
import { itemName } from '../../vendor/scm/lib/spx-parcels';
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { firmWords, lockedForWords, lockStage, locksSummary, MOST_RELEASED, searchLocks, shortWords, sinceWords, type PostageLock, type usePostageLocks } from '../../vendor/scm/lib/postage-locks';
import { primaryBtn } from './fleet/ui';

const TH = 'whitespace-nowrap border-b-2 border-border bg-surface-dim px-3 py-2 text-left text-[11.5px] font-semibold leading-tight text-ink';
const TD = 'border-b border-border-subtle px-3 py-2 align-top text-[13px] leading-tight text-ink';
const SMALL = 'mt-1 text-[11.5px] text-ink-muted';
const PILL = 'inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-semibold';
const TONE = { grey: 'bg-surface-dim text-ink-secondary', green: 'bg-synced/10 text-synced', amber: 'bg-warning-bg text-warning-text', red: 'bg-err/10 text-err' } as const;
const COLUMNS = ['Locked for', 'SO No.', 'Customer', 'Address Status', 'Items locked', 'Delivery date'];

function Row({ lock: l, tick }: { lock: PostageLock; tick: { on: boolean; set: (on: boolean) => void } | null }) {
  const stage = lockStage(l);
  return (
    <tr data-testid="locked-row" className={tick?.on ? 'bg-primary-soft' : l.overdue ? 'bg-err/5' : 'bg-surface hover:bg-surface-dim'}>
      {tick && <td className={cn(TD, 'w-9')}><input type="checkbox" aria-label={`Select ${l.soNumber}`} checked={tick.on} onChange={(e) => tick.set(e.target.checked)} /></td>}
      <td className={cn(TD, 'whitespace-nowrap')}><span className={cn(PILL, TONE[l.overdue ? 'red' : 'grey'])}>{lockedForWords(l)}</span><div className={SMALL}>{sinceWords(l)}</div></td>
      <td className={cn(TD, 'whitespace-nowrap')}><Link to={`/scm/sales-orders/${encodeURIComponent(l.soNumber)}`} className="font-mono font-semibold text-primary hover:underline">{l.soNumber}</Link></td>
      <td className={TD}><div className="font-medium">{l.customerName ?? '-'}</div><div className={SMALL}>{l.phone}</div></td>
      <td className={TD}><span className={cn(PILL, TONE[stage.tone])}>{stage.label}</span></td>
      <td className={TD}>
        {l.items.map((i, at) => <div key={`${i.itemCode}-${at}`} className="mb-0.5">{itemName(i)} x{i.qty} {shortWords(i) && <span className={cn(PILL, TONE.red)}>{shortWords(i)}</span>}</div>)}
      </td>
      <td className={TD}><div className="whitespace-nowrap">{fmtDate(l.deliveryDate)}</div><div className={SMALL}>{firmWords(l)}</div></td>
    </tr>
  );
}

/** The "Stock locked" list of Postage Planning, longest locked first. Its twin on a phone is mobile/MobileStockLocked.tsx. `toggle` is the switch, in one row with the search. */
export function StockLockedList({ query, toggle, canRelease }: { query: ReturnType<typeof usePostageLocks>; toggle: ReactNode; canRelease: boolean }) {
  const [search, setSearch] = useState('');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState<readonly PostageLock[] | null>(null);
  const locks = query.data?.locks ?? [];
  const shown = searchLocks(locks, search);
  const numbers = shown.map((l) => l.soNumber);
  const allShown = numbers.length > 0 && numbers.every((n) => ticked.has(n));
  const tick = (docs: readonly string[], on: boolean) => setTicked((was) => new Set(on ? [...was, ...docs] : [...was].filter((n) => !docs.includes(n))));
  const selected = locks.filter((l) => ticked.has(l.soNumber));
  const tooMany = selected.length > MOST_RELEASED;
  return (
    <div className="space-y-3">
      {query.isError && (
        <div role="alert" className="rounded-md border border-err/30 bg-err/5 px-3 py-2 text-[12.5px] text-err">
          <b>The locked stock could not be loaded.</b> {query.error.message} <button type="button" className="font-semibold underline" onClick={() => void query.refetch()}>Try again</button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {toggle}
        <input type="search" value={search} maxLength={100} onChange={(e) => setSearch(e.target.value)} aria-label="Search locked stock"
          placeholder="Search SO / customer / phone / item..." className="h-9 w-full rounded-md border border-border bg-surface px-3 text-[13px] text-ink outline-none focus:border-primary sm:w-72" />
        {query.data && <span className="text-[12px] text-ink-muted">{locksSummary(shown, query.data.maxDays)}</span>}
      </div>
      <div className="overflow-x-auto rounded-lg border border-border bg-surface shadow-stone">
        <table className="w-full border-separate border-spacing-0">
          <thead><tr>
            {canRelease && <th className={cn(TH, 'w-9')}><input type="checkbox" aria-label="Select all" disabled={numbers.length === 0} checked={allShown} onChange={() => tick(numbers, !allShown)} /></th>}
            {COLUMNS.map((c) => <th key={c} className={TH}>{c}</th>)}
          </tr></thead>
          <tbody>
            {shown.map((l) => <Row key={l.soNumber} lock={l} tick={canRelease ? { on: ticked.has(l.soNumber), set: (on) => tick([l.soNumber], on) } : null} />)}
            {shown.length === 0 && (
              <tr><td colSpan={COLUMNS.length + 1} className="px-3 py-10 text-center text-[13px] text-ink-muted">
                {!query.data ? (query.isError ? 'The list is not loaded.' : 'Loading locked stock...') : search ? 'Nothing matches this search.' : 'No stock is locked for postage.'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      {selected.length > 0 && (
        <div className="sticky bottom-4 z-20 mx-auto flex w-fit max-w-full flex-wrap items-center gap-4 rounded-lg border border-border bg-surface px-4 py-2.5 shadow-slab">
          <span className="text-[13px] font-semibold text-ink">{selected.length} selected</span>
          <button type="button" className={primaryBtn} disabled={tooMany} title={tooMany ? `Pick up to ${MOST_RELEASED} SOs` : undefined} onClick={() => setAsking(selected)}>Release stock ({selected.length})</button>
          <button type="button" className="text-[12.5px] font-semibold text-ink-secondary underline" onClick={() => setTicked(new Set())}>Clear</button>
        </div>
      )}
      {asking && <ReleaseStockDialog locks={asking} onClose={() => setAsking(null)} onDone={() => { setAsking(null); setTicked(new Set()); }} />}
    </div>
  );
}
