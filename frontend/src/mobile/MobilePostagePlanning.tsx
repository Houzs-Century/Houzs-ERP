import { useState } from 'react';
import { fmtSen } from '@2990s/shared';
import { regionTabsFrom } from '../vendor/scm/components/DeliveryPlanningBoard';
import { filterOrdersByRegion } from '../vendor/scm/lib/delivery-planning-queries';
import { MOST_CONVERTED } from '../vendor/scm/lib/postage-convert';
import { addressStatus, CONVERT_HELP, itemsCount, POSTAGE_TAB_HELP, POSTAGE_TAB_LABEL, searchPostage, shipToPostage, toUpdate, usePostagePlanning, type PostageRow } from '../vendor/scm/lib/postage-planning';
import { itemsText } from '../vendor/scm/lib/spx-parcels';
import { UPDATE_ADDRESS } from '../vendor/scm/lib/postage-address-update';
import { overdueCount, overdueTitle, usePostageLocks } from '../vendor/scm/lib/postage-locks';
import { MobileConvertToPostage } from './MobileConvertToPostage';
import { MobileStockLocked } from './MobileStockLocked';
import { MobileUpdateAddress } from './MobileUpdateAddress';
import './mobile.css';

const MUTED = { fontSize: 12, color: 'var(--mut)' } as const;
const CARD = { display: 'block', width: '100%', textAlign: 'left', border: '1px solid var(--line)', borderRadius: 12, background: 'var(--card)', padding: '11px 12px', marginBottom: 10, fontFamily: 'inherit', color: 'var(--ink)' } as const;
const PILL = { fontSize: 11, fontWeight: 700, borderRadius: 999, padding: '2px 8px', background: 'rgba(34,31,32,.08)', color: '#5b6055' } as const;

const PILL_RED = { background: 'rgba(184,51,31,.1)', color: 'var(--red, #b8331f)' } as const;

const OPEN = { display: 'block', width: '100%', background: 'none', border: 0, padding: 0, textAlign: 'left', fontFamily: 'inherit', color: 'inherit' } as const;

const Card = ({ o, onOpen, onUpdate, tick }: { o: PostageRow; onOpen: (docNo: string) => void; onUpdate: (docNo: string) => void; tick: { on: boolean; set: (on: boolean) => void } | null }) => (
  <section data-testid="m-postage" style={{ ...CARD, display: 'flex', gap: 10 }}>
  {tick && <input type="checkbox" style={{ width: 22, height: 22, flex: 'none' }} aria-label={`Select ${o.so_doc_no}`} checked={tick.on} onChange={(e) => tick.set(e.target.checked)} />}
  <div style={{ flex: 1, minWidth: 0 }}>
  <button type="button" onClick={() => onOpen(o.so_doc_no)} style={OPEN}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span style={{ color: 'var(--teal)', fontWeight: 700, fontSize: 13 }}>{o.so_doc_no}</span>
      <span style={{ ...PILL, marginLeft: 'auto', ...(toUpdate(o) ? PILL_RED : {}) }}>{addressStatus(o)}</span>
    </div>
    <div style={{ fontSize: 14, fontWeight: 700, marginTop: 4 }}>{o.debtor_name ?? '-'}</div>
    <div style={MUTED}>{[o.phone, shipToPostage(o)].filter(Boolean).join(', ')}</div>
    <div style={{ display: 'flex', gap: 10, marginTop: 8, fontSize: 12.5 }}>
      <span style={{ flex: 1, overflowWrap: 'anywhere' }}><b>{itemsCount(o)}</b> {itemsText(o.items_left)}</span>
      <b style={{ whiteSpace: 'nowrap' }}>{fmtSen(o.items_left_sen)}</b>
    </div>
    {o.accessories_left && <span style={{ ...PILL, display: 'inline-block', marginTop: 6 }}>Accessories left</span>}
  </button>
  {tick && toUpdate(o) && <button type="button" className="btn-ghost" style={{ marginTop: 8 }} aria-label={`${UPDATE_ADDRESS} of ${o.so_doc_no}`} onClick={() => onUpdate(o.so_doc_no)}>{UPDATE_ADDRESS}</button>}
  </div>
  </section>
);

/** Postage Planning on a phone: the twin of pages/scm-v2/PostagePlanningTab.tsx. Office staff only; the driver run sheet has no way in. */
export function MobilePostagePlanning({ canConvert, onBack, onOpenSo }: { canConvert: boolean; onBack: () => void; onOpenSo: (docNo: string) => void }) {
  const [search, setSearch] = useState('');
  const [region, setRegion] = useState('ALL');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [converting, setConverting] = useState<readonly string[] | null>(null);
  const [updating, setUpdating] = useState<string | null>(null);
  const [onLocked, setOnLocked] = useState(false);
  const list = usePostagePlanning(true);
  const locks = usePostageLocks();
  const late = overdueCount(locks.data?.locks ?? []);
  const regions = regionTabsFrom(list.data?.regions);
  const inRegion = filterOrdersByRegion(list.data?.rows ?? [], region, new Set(regions.map((r) => r.key)));
  const rows = searchPostage(inRegion, search);
  const selected = (list.data?.rows ?? []).map((o) => o.so_doc_no).filter((n) => ticked.has(n));
  const tick = (n: string, on: boolean) => setTicked((was) => new Set(on ? [...was, n] : [...was].filter((x) => x !== n)));
  const tooMany = selected.length > MOST_CONVERTED;
  return (
    <div className="hz-m" style={{ position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--app-bg)' }}>
      <header className="hdr">
        <div className="hdr-row">
          <div>
            <button type="button" onClick={onBack} className="back" style={{ marginBottom: 4 }}><span className="chev">‹</span> Back</button>
            <div className="eyebrow">Delivery</div>
            <div className="scr-title">{POSTAGE_TAB_LABEL}</div>
            <div style={MUTED}>{POSTAGE_TAB_HELP}{canConvert && !onLocked && ` ${CONVERT_HELP}`}</div>
          </div>
        </div>
        <div className="searchbar" style={{ marginTop: 10 }}>
          <input type="search" value={search} maxLength={100} aria-label="Search Postage Planning" placeholder={onLocked ? 'Search SO / customer / phone / item' : 'Search SO / ref / customer / phone'} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="seg" role="group" aria-label="Postage Planning view" style={{ marginTop: 10 }}>
          <button type="button" aria-pressed={!onLocked} className={onLocked ? '' : 'on'} style={{ minHeight: 40 }} onClick={() => setOnLocked(false)}>To post{list.data && ` (${inRegion.length})`}</button>
          <button type="button" aria-pressed={onLocked} className={onLocked ? 'on' : ''} style={{ minHeight: 40 }} onClick={() => setOnLocked(true)}>
            Stock locked{locks.data && ` (${locks.data.locks.length})`}
            {locks.data && late > 0 && <span title={overdueTitle(locks.data.maxDays)} style={{ marginLeft: 6, padding: '0 7px', borderRadius: 999, background: 'var(--red, #b8331f)', color: '#fff', fontSize: 11 }}>{late}</span>}
          </button>
        </div>
        {!onLocked && <div className="chips" style={{ marginTop: 10 }}>
          {regions.map((r) => <button key={r.key} type="button" aria-pressed={r.key === region} className={r.key === region ? 'chip on' : 'chip'} onClick={() => setRegion(r.key)}>{r.label}</button>)}
        </div>}
      </header>
      <div className="scroll hz-scroll" style={{ padding: 14, paddingBottom: 40 }}>
        {onLocked ? <MobileStockLocked query={locks} search={search} canRelease={canConvert} onOpenSo={onOpenSo} /> : <>
        {list.isError && (
          <div role="alert" style={{ ...CARD, color: 'var(--red, #b8331f)', fontSize: 12.5 }}>
            <b>The Postage Planning list could not be loaded.</b> {list.error.message}{' '}
            <button type="button" style={{ background: 'none', border: 0, padding: 0, color: 'var(--teal)', fontWeight: 700 }} onClick={() => void list.refetch()}>Try again</button>
          </div>
        )}
        {list.isPending && <div style={MUTED}>Loading SOs...</div>}
        {list.data && <div style={{ ...MUTED, marginBottom: 8 }}>{rows.length} SO{rows.length === 1 ? '' : 's'}</div>}
        {list.data && rows.length === 0 && <div style={MUTED}>{search ? 'Nothing matches this search.' : 'No SO has only accessories left to deliver.'}</div>}
        {rows.map((o) => <Card key={o.so_doc_no} o={o} onOpen={onOpenSo} onUpdate={setUpdating} tick={canConvert ? { on: ticked.has(o.so_doc_no), set: (on) => tick(o.so_doc_no, on) } : null} />)}
        {selected.length > 0 && (
          <div style={{ position: 'sticky', bottom: -28, zIndex: 5 }}>
            <button type="button" className="btn" style={{ width: '100%', border: 0, ...(tooMany ? { opacity: 0.5 } : {}) }} disabled={tooMany} onClick={() => setConverting(selected)}>{tooMany ? `Pick up to ${MOST_CONVERTED} SOs` : `Convert to postage (${selected.length})`}</button>
          </div>
        )}
        </>}
      </div>
      {updating && <MobileUpdateAddress soNumber={updating} onClose={() => setUpdating(null)} />}
      {converting && <MobileConvertToPostage soNumbers={converting} onClose={() => setConverting(null)} onDone={() => { setConverting(null); setTicked(new Set()); }} />}
    </div>
  );
}

export default MobilePostagePlanning;
