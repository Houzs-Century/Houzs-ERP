import { useState } from 'react';
import { fmtDate } from '../../../shared/src/vendor/shared/format';
import { ReleaseStockDialog } from '../vendor/scm/components/ReleaseStockDialog';
import { itemName } from '../vendor/scm/lib/spx-parcels';
import { firmWords, lockedForWords, lockStage, locksSummary, MOST_RELEASED, searchLocks, shortWords, sinceWords, type PostageLock, type usePostageLocks } from '../vendor/scm/lib/postage-locks';

const MUTED = { fontSize: 12, color: 'var(--mut)' } as const;
const CARD = { border: '1px solid var(--line)', borderRadius: 12, background: 'var(--card)', padding: '11px 12px', marginBottom: 10, color: 'var(--ink)' } as const;
const LATE = { borderColor: 'rgba(184,51,31,.4)', background: 'linear-gradient(rgba(184,51,31,.05), rgba(184,51,31,.05)), var(--card)' } as const;
const PILL = { fontSize: 11, fontWeight: 700, borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap' } as const;
const TONE = {
  grey: { background: 'rgba(34,31,32,.08)', color: 'var(--hz-dk-ink-secondary, #5b6055)' }, green: { background: 'rgba(28,107,64,.12)', color: 'var(--hz-dk-synced, #1c6b40)' },
  amber: { background: 'rgba(161,106,46,.14)', color: 'var(--hz-dk-warning-text, #7a4f1f)' }, red: { background: 'rgba(184,51,31,.1)', color: 'var(--red, #b8331f)' },
} as const;
const LINE = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } as const;
const OPEN = { display: 'block', width: '100%', background: 'none', border: 0, padding: 0, textAlign: 'left', fontFamily: 'inherit', color: 'inherit' } as const;

function Card({ lock: l, onOpen, tick }: { lock: PostageLock; onOpen: (docNo: string) => void; tick: { on: boolean; set: (on: boolean) => void } | null }) {
  const stage = lockStage(l);
  return (
    <section data-testid="m-locked" style={{ ...CARD, ...(l.overdue ? LATE : {}), display: 'flex', gap: 10 }}>
      {tick && <input type="checkbox" style={{ width: 22, height: 22, flex: 'none' }} aria-label={`Select ${l.soNumber}`} checked={tick.on} onChange={(e) => tick.set(e.target.checked)} />}
      <button type="button" onClick={() => onOpen(l.soNumber)} style={{ ...OPEN, flex: 1, minWidth: 0 }}>
        <div style={LINE}><span style={{ color: 'var(--teal)', fontWeight: 700, fontSize: 13 }}>{l.soNumber}</span><span style={{ ...PILL, ...TONE[l.overdue ? 'red' : 'grey'] }}>{lockedForWords(l)}</span></div>
        <div style={{ fontSize: 14, fontWeight: 700, marginTop: 4 }}>{l.customerName ?? '-'}</div>
        <div style={MUTED}>{[l.phone, sinceWords(l)].filter(Boolean).join(', ')}</div>
        <div style={{ fontSize: 12.5, margin: '7px 0', overflowWrap: 'anywhere' }}>
          {l.items.map((i, at) => <div key={`${i.itemCode}-${at}`}>{itemName(i)} x{i.qty} {shortWords(i) && <span style={{ ...PILL, ...TONE.red }}>{shortWords(i)}</span>}</div>)}
        </div>
        <div style={LINE}><span style={{ ...PILL, ...TONE[stage.tone] }}>{stage.label}</span><span style={MUTED}>Delivery {fmtDate(l.deliveryDate)}</span></div>
        <div style={{ ...MUTED, marginTop: 4 }}>{firmWords(l)}</div>
      </button>
    </section>
  );
}

/** The "Stock locked" list on a phone: the twin of pages/scm-v2/StockLockedList.tsx. The search box is the screen's own. */
export function MobileStockLocked({ query, search, canRelease, onOpenSo }: { query: ReturnType<typeof usePostageLocks>; search: string; canRelease: boolean; onOpenSo: (docNo: string) => void }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState<readonly PostageLock[] | null>(null);
  const locks = query.data?.locks ?? [];
  const shown = searchLocks(locks, search);
  const selected = locks.filter((l) => ticked.has(l.soNumber));
  const tooMany = selected.length > MOST_RELEASED;
  const tick = (n: string, on: boolean) => setTicked((was) => new Set(on ? [...was, n] : [...was].filter((x) => x !== n)));
  return (
    <>
      {query.isError && (
        <div role="alert" style={{ ...CARD, color: 'var(--red, #b8331f)', fontSize: 12.5 }}>
          <b>The locked stock could not be loaded.</b> {query.error.message}{' '}
          <button type="button" style={{ background: 'none', border: 0, padding: 0, color: 'var(--teal)', fontWeight: 700 }} onClick={() => void query.refetch()}>Try again</button>
        </div>
      )}
      {query.isPending && <div style={MUTED}>Loading locked stock...</div>}
      {query.data && <div style={{ ...MUTED, marginBottom: 8 }}>{locksSummary(shown, query.data.maxDays)}</div>}
      {query.data && shown.length === 0 && <div style={MUTED}>{search ? 'Nothing matches this search.' : 'No stock is locked for postage.'}</div>}
      {shown.map((l) => <Card key={l.soNumber} lock={l} onOpen={onOpenSo} tick={canRelease ? { on: ticked.has(l.soNumber), set: (on) => tick(l.soNumber, on) } : null} />)}
      {selected.length > 0 && (
        <div style={{ position: 'sticky', bottom: -28, zIndex: 5 }}>
          <button type="button" className="btn" disabled={tooMany} onClick={() => setAsking(selected)}>{tooMany ? `Pick up to ${MOST_RELEASED} SOs` : `Release stock (${selected.length})`}</button>
        </div>
      )}
      {asking && <ReleaseStockDialog locks={asking} onClose={() => setAsking(null)} onDone={() => { setAsking(null); setTicked(new Set()); }} />}
    </>
  );
}
