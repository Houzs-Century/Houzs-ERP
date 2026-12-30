import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { fmtSen } from '@2990s/shared';
import { cn } from '../../lib/utils';
import { addressStatus, itemsCount, searchPostage, shipToPostage, toUpdate, type PostageRow } from '../../vendor/scm/lib/postage-planning';
import { MOST_CONVERTED } from '../../vendor/scm/lib/postage-convert';
import { itemsText } from '../../vendor/scm/lib/spx-parcels';
import { UPDATE_ADDRESS } from '../../vendor/scm/lib/postage-address-update';
import { LOCKED_VIEW, overdueCount, overdueTitle, POSTAGE_VIEW_PARAM, usePostageLocks } from '../../vendor/scm/lib/postage-locks';
import { ConvertToPostageDrawer } from './ConvertToPostageDrawer';
import { StockLockedList } from './StockLockedList';
import { UpdateAddressDrawer } from './UpdateAddressDrawer';
import { primaryBtn, secondaryBtn, Segmented } from './fleet/ui';

const TH = 'whitespace-nowrap border-b-2 border-border bg-surface-dim px-3 py-2 text-left text-[11.5px] font-semibold leading-tight text-ink';
const TD = 'border-b border-border-subtle px-3 py-2 align-middle text-[13px] leading-tight text-ink';
const SMALL = 'mt-0.5 text-[11.5px] text-ink-muted';
const PILL = 'inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wider';
const TAG = 'inline-flex whitespace-nowrap rounded border border-border bg-surface-dim px-1.5 py-0.5 text-[11px] font-semibold text-ink-secondary';
const COLUMNS = ['Address Status', 'SO No.', 'Customer', 'Ship to', 'Items', 'Value', 'Delivery by'];

const Two = ({ top, sub }: { top: ReactNode; sub: ReactNode }) => <div className="whitespace-nowrap"><div className="font-medium">{top}</div><div className={SMALL}>{sub}</div></div>;

/** Postage Planning: the SOs with only accessories left to deliver, and behind the switch the SOs whose stock is locked. `rows` null = not loaded yet. */
export function PostagePlanningTab({ rows, error, onRetry, ticked, onTick, canConvert }: {
  rows: readonly PostageRow[] | null; error: Error | null; onRetry: () => void;
  ticked: ReadonlySet<string>; onTick: (next: ReadonlySet<string>) => void; canConvert: boolean;
}) {
  const [converting, setConverting] = useState<readonly string[] | null>(null);
  const [updating, setUpdating] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [params, setParams] = useSearchParams();
  const locks = usePostageLocks();
  const shown = searchPostage(rows ?? [], search);
  const numbers = shown.map((o) => o.so_doc_no);
  const allShown = numbers.length > 0 && numbers.every((n) => ticked.has(n));
  const tick = (docs: readonly string[], on: boolean) => onTick(new Set(on ? [...ticked, ...docs] : [...ticked].filter((n) => !docs.includes(n))));
  const selected = (rows ?? []).filter((o) => ticked.has(o.so_doc_no));
  const view = params.get(POSTAGE_VIEW_PARAM) === LOCKED_VIEW ? LOCKED_VIEW : 'post';
  const late = overdueCount(locks.data?.locks ?? []);
  const toggle = (
    <Segmented label="Postage Planning view" value={view}
      options={[
        ['post', `To post${rows ? ` (${rows.length})` : ''}`],
        [LOCKED_VIEW, <>Stock locked{locks.data && ` (${locks.data.locks.length})`}{locks.data && late > 0 && <span title={overdueTitle(locks.data.maxDays)} className="ml-1.5 rounded-full bg-err px-1.5 text-[11px] font-bold text-white">{late}</span>}</>],
      ]}
      onChange={(to) => setParams((was) => { const next = new URLSearchParams(was); if (to === LOCKED_VIEW) next.set(POSTAGE_VIEW_PARAM, to); else next.delete(POSTAGE_VIEW_PARAM); return next; }, { replace: true })} />
  );
  if (view === LOCKED_VIEW) return <StockLockedList query={locks} toggle={toggle} canRelease={canConvert} />;
  return (
    <div className="space-y-3">
      {error && (
        <div role="alert" className="rounded-md border border-err/30 bg-err/5 px-3 py-2 text-[12.5px] text-err">
          <b>The Postage Planning list could not be loaded.</b> {error.message} <button type="button" className="font-semibold underline" onClick={onRetry}>Try again</button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {toggle}
        <input type="search" value={search} maxLength={100} onChange={(e) => setSearch(e.target.value)} aria-label="Search Postage Planning"
          placeholder="Search SO / ref / customer / phone..." className="h-9 w-full rounded-md border border-border bg-surface px-3 text-[13px] text-ink outline-none focus:border-primary sm:w-72" />
        {rows && <span className="text-[12px] text-ink-muted">{shown.length} SO{shown.length === 1 ? '' : 's'}</span>}
      </div>
      <div className="overflow-x-auto rounded-lg border border-border bg-surface shadow-stone">
        <table className="w-full border-separate border-spacing-0">
          <thead><tr>
            <th className={cn(TH, 'w-9')}><input type="checkbox" aria-label="Select all" disabled={numbers.length === 0} checked={allShown} onChange={() => tick(numbers, !allShown)} /></th>
            {COLUMNS.map((c) => <th key={c} className={TH}>{c}</th>)}
          </tr></thead>
          <tbody>
            {shown.map((o) => (
              <tr key={o.so_doc_no} data-testid="postage-row" className={ticked.has(o.so_doc_no) ? 'bg-primary-soft' : 'bg-surface hover:bg-surface-dim'}>
                <td className={cn(TD, 'w-9')}><input type="checkbox" aria-label={`Select ${o.so_doc_no}`} checked={ticked.has(o.so_doc_no)} onChange={(e) => tick([o.so_doc_no], e.target.checked)} /></td>
                <td className={TD}>
                  <span className={cn(PILL, toUpdate(o) ? 'bg-err/10 text-err' : 'bg-surface-dim text-ink-secondary')}>{addressStatus(o)}</span>
                  {canConvert && toUpdate(o) && <button type="button" className={cn(secondaryBtn, 'mt-1 block')} aria-label={`${UPDATE_ADDRESS} of ${o.so_doc_no}`} onClick={() => setUpdating(o.so_doc_no)}>{UPDATE_ADDRESS}</button>}
                </td>
                <td className={TD}><Two top={<Link to={`/scm/sales-orders/${encodeURIComponent(o.so_doc_no)}`} className="font-mono font-semibold text-primary hover:underline">{o.so_doc_no}</Link>} sub={o.so_ref} /></td>
                <td className={TD}><Two top={o.debtor_name ?? '-'} sub={o.phone} /></td>
                <td className={cn(TD, 'whitespace-nowrap')}>{shipToPostage(o)}</td>
                <td className={TD}>
                  {itemsCount(o)}<div className={SMALL}>{itemsText(o.items_left)}</div>
                  {o.accessories_left && <div className="mt-1"><span className={TAG} title="The lorry goods of this SO are delivered.">Accessories left</span></div>}
                </td>
                <td className={cn(TD, 'whitespace-nowrap')}>{fmtSen(o.items_left_sen)}</td>
                <td className={TD}><span className={TAG}>Courier</span></td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr><td colSpan={COLUMNS.length + 1} className="px-3 py-10 text-center text-[13px] text-ink-muted">
                {rows === null ? (error ? 'The list is not loaded.' : 'Loading SOs...') : search ? 'Nothing matches this search.' : 'No SO has only accessories left to deliver.'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      {selected.length > 0 && (
        <div className="sticky bottom-4 z-20 mx-auto flex w-fit max-w-full flex-wrap items-center gap-4 rounded-lg border border-border bg-surface px-4 py-2.5 shadow-slab">
          <span className="text-[13px] font-semibold text-ink">{selected.length} selected</span>
          <span className="text-[12.5px] text-ink-secondary">Total Amount <b className="text-ink">{fmtSen(selected.reduce((sum, o) => sum + o.items_left_sen, 0))}</b></span>
          {canConvert && (
            <button type="button" className={primaryBtn} disabled={selected.length > MOST_CONVERTED} title={selected.length > MOST_CONVERTED ? `Pick up to ${MOST_CONVERTED} SOs` : undefined}
              onClick={() => setConverting(selected.map((o) => o.so_doc_no))}>Convert to postage ({selected.length})</button>
          )}
          <button type="button" className="text-[12.5px] font-semibold text-ink-secondary underline" onClick={() => onTick(new Set())}>Clear</button>
        </div>
      )}
      {updating && <UpdateAddressDrawer soNumber={updating} onClose={() => setUpdating(null)} />}
      {converting && <ConvertToPostageDrawer soNumbers={converting} onClose={() => setConverting(null)} onDone={() => { setConverting(null); onTick(new Set()); }} />}
    </div>
  );
}
