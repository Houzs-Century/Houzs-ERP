import { useState } from 'react';
import { fmtSen } from '@2990s/shared';
import { regionTabsFrom } from '../vendor/scm/components/DeliveryPlanningBoard';
import { filterOrdersByRegion } from '../vendor/scm/lib/delivery-planning-queries';
import { addressStatus, itemsCount, POSTAGE_TAB_HELP, POSTAGE_TAB_LABEL, searchPostage, shipToPostage, usePostagePlanning, type PostageRow } from '../vendor/scm/lib/postage-planning';
import { itemsText } from '../vendor/scm/lib/spx-parcels';
import './mobile.css';

const MUTED = { fontSize: 12, color: 'var(--mut)' } as const;
const CARD = { display: 'block', width: '100%', textAlign: 'left', border: '1px solid var(--line)', borderRadius: 12, background: 'var(--card)', padding: '11px 12px', marginBottom: 10, fontFamily: 'inherit', color: 'var(--ink)' } as const;
const PILL = { fontSize: 11, fontWeight: 700, borderRadius: 999, padding: '2px 8px', background: 'rgba(34,31,32,.08)', color: '#5b6055' } as const;

const Card = ({ o, onOpen }: { o: PostageRow; onOpen: (docNo: string) => void }) => (
  <button type="button" data-testid="m-postage" onClick={() => onOpen(o.so_doc_no)} style={CARD}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span style={{ color: 'var(--teal)', fontWeight: 700, fontSize: 13 }}>{o.so_doc_no}</span>
      <span style={{ ...PILL, marginLeft: 'auto' }}>{addressStatus(o)}</span>
    </div>
    <div style={{ fontSize: 14, fontWeight: 700, marginTop: 4 }}>{o.debtor_name ?? '-'}</div>
    <div style={MUTED}>{[o.phone, shipToPostage(o)].filter(Boolean).join(', ')}</div>
    <div style={{ display: 'flex', gap: 10, marginTop: 8, fontSize: 12.5 }}>
      <span style={{ flex: 1, overflowWrap: 'anywhere' }}><b>{itemsCount(o)}</b> {itemsText(o.items_left)}</span>
      <b style={{ whiteSpace: 'nowrap' }}>{fmtSen(o.items_left_sen)}</b>
    </div>
    {o.accessories_left && <span style={{ ...PILL, display: 'inline-block', marginTop: 6 }}>Accessories left</span>}
  </button>
);

/** Postage Planning on a phone: the twin of pages/scm-v2/PostagePlanningTab.tsx. Office staff only; the driver run sheet has no way in. */
export function MobilePostagePlanning({ onBack, onOpenSo }: { onBack: () => void; onOpenSo: (docNo: string) => void }) {
  const [search, setSearch] = useState('');
  const [region, setRegion] = useState('ALL');
  const list = usePostagePlanning(true);
  const regions = regionTabsFrom(list.data?.regions);
  const rows = searchPostage(filterOrdersByRegion(list.data?.rows ?? [], region, new Set(regions.map((r) => r.key))), search);
  return (
    <div className="hz-m" style={{ position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--app-bg)' }}>
      <header className="hdr">
        <div className="hdr-row">
          <div>
            <button type="button" onClick={onBack} className="back" style={{ marginBottom: 4 }}><span className="chev">‹</span> Back</button>
            <div className="eyebrow">Delivery</div>
            <div className="scr-title">{POSTAGE_TAB_LABEL}</div>
            <div style={MUTED}>{POSTAGE_TAB_HELP}</div>
          </div>
        </div>
        <div className="searchbar" style={{ marginTop: 10 }}>
          <input type="search" value={search} maxLength={100} aria-label="Search Postage Planning" placeholder="Search SO / ref / customer / phone" onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="chips" style={{ marginTop: 10 }}>
          {regions.map((r) => <button key={r.key} type="button" aria-pressed={r.key === region} className={r.key === region ? 'chip on' : 'chip'} onClick={() => setRegion(r.key)}>{r.label}</button>)}
        </div>
      </header>
      <div className="scroll hz-scroll" style={{ padding: 14, paddingBottom: 40 }}>
        {list.isError && (
          <div role="alert" style={{ ...CARD, color: 'var(--red, #b8331f)', fontSize: 12.5 }}>
            <b>The Postage Planning list could not be loaded.</b> {list.error.message}{' '}
            <button type="button" style={{ background: 'none', border: 0, padding: 0, color: 'var(--teal)', fontWeight: 700 }} onClick={() => void list.refetch()}>Try again</button>
          </div>
        )}
        {list.isPending && <div style={MUTED}>Loading SOs...</div>}
        {list.data && <div style={{ ...MUTED, marginBottom: 8 }}>{rows.length} SO{rows.length === 1 ? '' : 's'}</div>}
        {list.data && rows.length === 0 && <div style={MUTED}>{search ? 'Nothing matches this search.' : 'No SO has only accessories left to deliver.'}</div>}
        {rows.map((o) => <Card key={o.so_doc_no} o={o} onOpen={onOpenSo} />)}
      </div>
    </div>
  );
}

export default MobilePostagePlanning;
