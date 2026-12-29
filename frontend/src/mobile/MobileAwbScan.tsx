import { useEffect, useRef, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { useScanHomeIcon } from '../lib/scanIcon';
import { useQrScanner } from '../lib/use-qr-scanner';
import {
  documentsLine, leftWords, packingLine, scanBadge, timeOf, useAwbScan, usePackerNames, usePackingWarehouse, useParcelsToPack,
  type PackingWarehouse, type ParcelToPack, type Scanned,
} from '../vendor/scm/lib/awb-scan';
import { slotText } from '../vendor/scm/lib/courier-parcels';
import css from './MobileAwbScan.module.css';
import './mobile.css';

const isPhone = (): boolean => window.matchMedia('(pointer: coarse)').matches;
const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : 'The parcels could not be loaded.');

function Camera({ onRead, paused }: { onRead: (value: string) => void; paused: boolean }) {
  const { videoRef, scanning, cameraError, torchSupported, torchOn, start, stop, toggleTorch } = useQrScanner(onRead, 'code_128');
  const wanted = useRef(isPhone());
  useEffect(() => {
    if (paused) {
      stop();
      return;
    }
    if (wanted.current) void start();
    const onVisible = () => {
      if (document.visibilityState === 'hidden') stop();
      else if (wanted.current) void start();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [paused, start, stop]);
  const press = () => {
    wanted.current = !scanning;
    if (scanning) stop(); else void start();
  };
  return (
    <>
      <div className={css.camBox}>
        <button type="button" className={css.cam} onClick={press} aria-label={scanning ? 'Stop the camera' : 'Open the camera'}>
          {scanning && <video ref={videoRef} playsInline muted />}
          <span className={css.frame} />
          <span className={css.line} />
          <span className={css.label}>{scanning ? 'Scanning. Tap to stop' : 'Tap to scan'}</span>
        </button>
        {scanning && torchSupported && <button type="button" className={css.torch} aria-pressed={torchOn} onClick={() => void toggleTorch()}>Light</button>}
      </div>
      {cameraError && <div role="alert" className={`${css.res} ${css.red}`}>{cameraError} You can also type the tracking number.</div>}
    </>
  );
}

function Result({ last, nameOf }: { last: Scanned | null; nameOf: (id: number | null) => string | null }) {
  if (!last) return <div className={`${css.res} ${css.grey}`}>Point the camera at the barcode on the courier label.</div>;
  const { code, answer, problem } = last;
  if (!answer) {
    return (
      <div role="alert" className={`${css.res} ${css.red}`}>
        <div className={css.head}><span className="badge b-red">Not scanned</span><span className={css.mono}>{code}</span></div>
        <p>{problem}</p>
      </div>
    );
  }
  const { parcel, result, whatsapp } = answer;
  const badge = scanBadge(answer);
  const by = result === 'ALREADY_PACKED' && parcel ? nameOf(parcel.packedByUserId) : null;
  const inside = parcel ? packingLine(parcel) : '';
  return (
    <>
      <div role="status" className={`${css.res} ${css[badge.tone]}`}>
        <div className={css.head}><span className={`badge b-${badge.tone}`}>{badge.text}</span><span className={css.mono}>{code}</span></div>
        <p><b>{answer.message}</b>{by && ` Scanned by ${by}.`}</p>
        {parcel && <p><b>{parcel.customerName}</b>{inside && ` - ${inside}`}<br />{documentsLine(parcel)}</p>}
        {whatsapp && <p className={parcel?.whatsapp?.status === 'FAILED' ? css.untold : undefined}><b>{whatsapp.message}</b></p>}
      </div>
      {whatsapp?.sentText && <div className={css.bubble}>{whatsapp.sentText}</div>}
    </>
  );
}

function ParcelRow({ p, by }: { p: ParcelToPack; by: string | null }) {
  const inside = packingLine(p);
  return (
    <div className={`card ${css.parcel}`} data-testid="to-pack">
      <div className={css.about}>
        <div className={css.mono}>{p.trackingNo ?? '-'}</div>
        <div className={css.name}>{p.customerName}</div>
        {inside && <div className={css.small}>{inside}</div>}
        <div className={css.small}>{documentsLine(p)}</div>
        <div className={css.small}>Pickup {slotText(p.pickupSlot)}</div>
      </div>
      <div className={css.side}>
        <span className={`badge b-${p.packedAt ? 'green' : 'amber'}`}>{p.packedAt ? 'Packed' : 'To pack'}</span>
        {p.packedAt && <div style={{ marginTop: 5 }}>{[timeOf(p.packedAt), by].filter(Boolean).join(' - ')}</div>}
        {p.whatsapp?.status === 'SENT' && p.whatsapp.sentAt && <div className={css.told}>{p.courier ?? 'Courier'} told {timeOf(p.whatsapp.sentAt)}</div>}
        {p.whatsapp?.status === 'FAILED' && <div className={css.untold}>WhatsApp not sent yet</div>}
      </div>
    </div>
  );
}

function Section({ title, parcels, nameOf }: { title: string; parcels: readonly ParcelToPack[]; nameOf: (id: number | null) => string | null }) {
  if (parcels.length === 0) return null;
  return (
    <>
      <div className={css.section}><span>{title}</span><span>{parcels.length}</span></div>
      {parcels.map((p) => <ParcelRow key={p.doId} p={p} by={nameOf(p.packedByUserId)} />)}
    </>
  );
}

function PickWarehouse({ onPick }: { onPick: (w: PackingWarehouse) => void }) {
  const list = useParcelsToPack(null);
  const warehouses = list.data?.warehouses;
  if (list.isPending) return <div className={css.small}>Loading warehouses...</div>;
  if (!warehouses) {
    return (
      <div role="alert" className={`${css.res} ${css.red}`}>
        {list.isError ? reasonOf(list.error) : 'The warehouses could not be loaded.'} <button type="button" className={css.link} onClick={() => void list.refetch()}>Try again</button>
      </div>
    );
  }
  if (warehouses.length === 0) return <div className={`${css.res} ${css.grey}`}>This company has no active warehouse.</div>;
  return (
    <>
      <div className={css.name}>Which warehouse are you in?</div>
      {warehouses.map((w) => <button key={w.id} type="button" className={`card ${css.pick}`} onClick={() => onPick(w)}>{w.name}</button>)}
    </>
  );
}

function Packing({ warehouse, onWarehouseGone }: { warehouse: PackingWarehouse; onWarehouseGone: () => void }) {
  const [typed, setTyped] = useState('');
  const [listOpen, setListOpen] = useState(false);
  const list = useParcelsToPack(warehouse.id);
  const { last, sending, scan, fromCamera } = useAwbScan(warehouse.id, onWarehouseGone);
  const { toPack = [], packed = [], warehouses } = list.data ?? {};
  const gone = !list.isFetching && !!warehouses && !warehouses.some((w) => w.id === warehouse.id);
  useEffect(() => { if (gone) onWarehouseGone(); }, [gone, onWarehouseGone]);
  const names = usePackerNames([...packed.map((p) => p.packedByUserId), last?.answer?.parcel?.packedByUserId]);
  const nameOf = (id: number | null) => (id === null ? null : names.get(id) ?? null);
  const check = (e: FormEvent) => {
    e.preventDefault();
    if (typed.trim() === '') return;
    scan(typed);
    setTyped('');
  };
  const openList = () => { setListOpen(true); void list.refetch(); };
  return (
    <>
      <Camera onRead={fromCamera} paused={listOpen} />
      <form className={css.typed} onSubmit={check}>
        <div className="searchbar">
          <input value={typed} maxLength={100} onChange={(e) => setTyped(e.target.value)} placeholder="Or type the tracking number" aria-label="Tracking number" autoComplete="off" autoFocus={!isPhone()} autoCapitalize="characters" />
        </div>
        <button type="submit" className={`btn-ghost ${css.check}`}>Check</button>
      </form>
      {sending && <div className={css.small} role="status">Checking {last ? 'the next parcel' : 'the parcel'}...</div>}
      <Result last={last} nameOf={nameOf} />
      {list.isError && (
        <div role="alert" className={`${css.res} ${css.red}`}>The list could not be loaded. {reasonOf(list.error)} <button type="button" className={css.link} onClick={() => void list.refetch()}>Try again</button></div>
      )}
      {list.data && <button type="button" className={`card ${css.left}`} onClick={openList}><b>{leftWords(toPack.length)}</b><span>See list ›</span></button>}
      {listOpen && (
        <div className="sheet-bd" onClick={(e) => { if (e.target === e.currentTarget) setListOpen(false); }}>
          <div className={`sheet ${css.panel}`} role="dialog" aria-modal="true" aria-label="Parcels to pack">
            <div className="grab" />
            <div className="sheet-head">
              <div><div className="eyebrow">Warehouse · {warehouse.code}</div><div className="sheet-t">{leftWords(toPack.length)}</div></div>
              <button type="button" className="sheet-x" onClick={() => setListOpen(false)} aria-label="Close"><X size={14} /></button>
            </div>
            <div className="sheet-scroll" style={{ gap: 10 }}>
              {toPack.length === 0 && <div className={`${css.res} ${css.grey}`}>No unpacked parcels found for {warehouse.name}. New parcels show here by themselves.</div>}
              <Section title="To pack" parcels={toPack} nameOf={nameOf} />
              <Section title="Packed" parcels={packed} nameOf={nameOf} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Courier packing: scan the AWB on each parcel to mark it packed. The phone and the computer show the same page. */
export function MobileAwbScan({ onBack }: { onBack: (() => void) | null }) {
  useScanHomeIcon();
  const { warehouse, pick } = usePackingWarehouse();
  return (
    <div className="hz-m" style={{ position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--app-bg)' }}>
      <header className="hdr">
        {onBack && <div className="hdr-row"><button type="button" onClick={onBack} className="back"><span className="chev">‹</span> Back</button></div>}
        {warehouse && <div className="eyebrow" style={{ marginTop: 6 }}>Warehouse · {warehouse.code}<button type="button" className={css.change} onClick={() => pick(null)}>Change</button></div>}
        <div className="hdr-row"><div className="scr-title">Courier packing</div></div>
        <div className={css.hint}>Scan the barcode on each courier label. The parcel is marked packed when its label is scanned.</div>
      </header>
      <div className={`scroll hz-scroll ${css.body}`}>
        {warehouse ? <Packing key={warehouse.id} warehouse={warehouse} onWarehouseGone={() => pick(null)} /> : <PickWarehouse onPick={pick} />}
      </div>
    </div>
  );
}
