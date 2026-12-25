import { useMemo, useState } from 'react';
import { useIsFetching } from '@tanstack/react-query';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from '../../../components/Button';
import { fmtSen } from '../../../lib/scm';
import type { StopEta } from '../../../vendor/scm/lib/live-eta';
import { fmtKm } from '../../../vendor/scm/lib/lorry-routes-queries';
import type { LorryRow } from '../../../vendor/scm/lib/lorries-queries';
import { soRowTarget, useScheduleDelivery } from '../../../vendor/scm/lib/delivery-planning-queries';
import { useMoveStop, useRecordMove } from '../../../vendor/scm/lib/trips-queries';
import { writeFailedAs } from '../../../vendor/scm/lib/mutation-error';
import { useEscapeLayer } from '../../../lib/escapeStack';
import { fmtMinutes, type FleetDocRow, type LorryRun } from './board-data';
import { moveOptions, sourceRecord, type MoveOption } from './replan';

type Ctx = Parameters<typeof moveOptions>[3];

const clock = (min: number) => { const h = Math.floor(min / 60) % 24; return `${h % 12 || 12}:${String(Math.round(min % 60)).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

/** 3PL lorries the stop can go to: active, not in-house. PURE. */
export function threePlLorries(lorries: readonly LorryRow[]): LorryRow[] {
  return lorries.filter((l) => l.active && (l.is_internal ?? l.isInternal) === false);
}

/** Re-plan one late stop of a run: a shorter order for the same lorry, another own lorry with room, or a 3PL lorry.
 *  Every figure is the free straight-line estimate the live ETA uses; nothing here calls a map. */
export function ReplanModal({ run, atRisk, etaByRef, runs, ctx, lorries, date, hasShorter, onShorter, onClose, onApplied }: {
  run: LorryRun; atRisk: FleetDocRow[]; etaByRef: ReadonlyMap<string, StopEta>; runs: readonly LorryRun[]; ctx: Ctx;
  lorries: readonly LorryRow[]; date: string; hasShorter: boolean; onShorter: () => void; onClose: () => void; onApplied: () => void;
}) {
  const asking = useIsFetching({ queryKey: ['lorry-route', 'legs'] }) > 0;
  const [ref, setRef] = useState(atRisk.at(0)?.soDocNo ?? '');
  const [done, setDone] = useState<string | null>(null);
  const [threePlId, setThreePlId] = useState('');
  const doc = atRisk.find((d) => d.soDocNo === ref) ?? atRisk.at(0) ?? null;
  const move = useMoveStop();
  const schedule = useScheduleDelivery();
  const record = useRecordMove();
  const busy = move.isPending || schedule.isPending;
  const close = () => { if (!busy) onClose(); };
  useEscapeLayer(close, true);
  const options = useMemo(() => (doc ? moveOptions(run, doc, runs, ctx) : []), [doc, run, runs, ctx]);
  const threePl = threePlLorries(lorries);
  const onTheRoad = (run.trip?.status ?? '').toUpperCase() === 'IN_PROGRESS';

  const keep = (toLorryId: string, toPlate: string) => {
    if (!doc || !run.trip) return;
    record.mutate({ tripId: run.trip.id, ...sourceRecord(run, doc, ctx), movedSoDocNo: doc.soDocNo, toLorryId });
    setDone(`${doc.customer || doc.soDocNo} now rides ${toPlate}. Its crew and packing list follow the new lorry; the driver's phone shows it on the next refresh.`);
    onApplied();
  };
  const toLorry = (o: MoveOption) => {
    if (!doc?.latestLiveDoId || !o.run.trip || !o.run.lorryId) return;
    move.mutate({ doId: doc.latestLiveDoId, targetTripId: o.run.trip.id, position: o.positionAmongAllTripStops }, {
      onSuccess: (r) => {
        if (!r.ok) writeFailedAs('Moved with problems')(new Error(r.crewSyncError ? `The new lorry's crew was not copied onto the order: ${r.crewSyncError}` : `${r.failed ?? 0} stop update(s) failed.`));
        keep(o.run.lorryId!, o.run.plate);
      },
      onError: writeFailedAs('The stop was not moved'),
    });
  };
  const to3pl = () => {
    const l = threePl.find((x) => x.id === threePlId);
    if (!doc || !l) return;
    schedule.mutate({ ...soRowTarget(doc.order), lorryId: l.id, tripDate: date }, { onSuccess: () => keep(l.id, l.plate) });
  };

  const late = doc ? etaByRef.get(doc.soDocNo)?.lateMin ?? 0 : 0;
  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-ink/20 p-4" onClick={close}>
      <div role="dialog" aria-modal="true" aria-label={`Re-plan ${run.plate}`} className="flex max-h-[90vh] w-full max-w-[760px] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-slab" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between border-b border-border p-4">
          <div>
            <div className="text-[15px] font-bold text-ink">Re-plan at-risk stop · {run.plate}</div>
            <div className="text-[12px] text-ink-muted">{atRisk.length} stop{atRisk.length === 1 ? '' : 's'} on this lorry will reach the customer after the slot by the live ETA.</div>
          </div>
          <button type="button" onClick={close} disabled={busy} aria-label="Close" className="rounded-md p-1 text-ink-muted hover:bg-surface-2 hover:text-ink"><X size={18} /></button>
        </div>
        {done ? (
          <div className="space-y-3 p-4 text-[12.5px] text-ink">
            <p>{done}</p>
            <p className="text-ink-muted">The customer is not told by the system: call or message them if the time changes.</p>
            <div className="flex justify-end"><Button variant="primary" onClick={onClose}>Done</Button></div>
          </div>
        ) : !doc ? (
          <p className="p-4 text-[12.5px] text-ink-muted">No stop on this lorry is late now.</p>
        ) : (
          <div className="flex-1 space-y-4 overflow-y-auto p-4 text-[12.5px]">
            <label className="block">
              <span className="text-[11px] text-ink-muted">Stop</span>
              <select className="h-9 w-full rounded-md border border-border bg-surface px-2 text-ink" value={doc.soDocNo} onChange={(e) => setRef(e.target.value)} disabled={busy}>
                {atRisk.map((d) => <option key={d.soDocNo} value={d.soDocNo}>{d.customer || d.soDocNo} · {d.slotLabel || 'no slot'} · {fmtMinutes(etaByRef.get(d.soDocNo)?.lateMin ?? 0)} late</option>)}
              </select>
            </label>
            <p className="text-ink-secondary">{doc.customer || doc.soDocNo} ({doc.soDocNo}) is due {fmtMinutes(late)} after its slot ({doc.slotLabel || 'no slot'}).</p>
            {onTheRoad && <p className="rounded-md border border-warning-text/40 bg-warning-bg p-2 text-warning-text">This lorry has left the warehouse. If the goods are already on it, moving the stop does not move the goods: check with the driver first.</p>}

            <section>
              <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">1. Shorter route, same lorry</div>
              {hasShorter
                ? <Button variant="secondary" onClick={onShorter} disabled={busy}>Open the shorter route</Button>
                : <p className="text-ink-muted">{asking ? 'Checking road distances…' : 'No shorter order for this lorry: swapping its open stops inside their slots saves under 1 km or makes another stop late.'}</p>}
            </section>

            <section>
              <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">2. Another own lorry</div>
              {options.length === 0 ? <p className="text-ink-muted">No other own lorry run is open today, or the map could not place its stops.</p> : (
                <table className="w-full">
                  <thead>
                    <tr className="font-mono text-[10px] uppercase tracking-brand text-ink-muted">
                      {['Lorry', 'At stop', 'Other stops made late', 'Extra km', 'Order value / limit', ''].map((h) => <th key={h} className="py-1 text-left font-semibold">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {options.map((o) => {
                      const over = o.revenueChecked && o.revenueSen > o.maxRevenueSen;
                      return (
                        <tr key={o.run.trip!.id} className="border-t border-border-subtle">
                          <td className="py-1.5 font-mono font-semibold">{o.run.plate}</td>
                          <td className={`py-1.5 font-mono tabular-nums ${o.onTime ? 'text-synced' : 'text-err'}`}>{o.etaMin == null ? '-' : clock(o.etaMin)} {o.onTime ? 'on time' : 'late'}</td>
                          <td className={`py-1.5 font-mono tabular-nums ${o.newlyLate ? 'text-err' : ''}`}>{o.newlyLate}</td>
                          <td className="py-1.5 font-mono tabular-nums">{fmtKm(Math.max(0, o.addedKm) * 1000)}</td>
                          <td className={`py-1.5 font-mono tabular-nums ${over ? 'text-err' : ''}`}>{fmtSen(o.revenueSen)} / {o.revenueChecked ? fmtSen(o.maxRevenueSen) : 'sets, not checked'}</td>
                          <td className="py-1.5 text-right"><Button variant={o === options[0] ? 'primary' : 'secondary'} onClick={() => toLorry(o)} disabled={busy || !doc.latestLiveDoId}>Move here</Button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>

            <section>
              <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">3. 3PL lorry</div>
              {threePl.length === 0 ? <p className="text-ink-muted">No active 3PL lorry is set up in Fleet.</p> : (
                <div className="flex items-center gap-2">
                  <select aria-label="3PL lorry" className="h-9 flex-1 rounded-md border border-border bg-surface px-2 text-ink" value={threePlId} onChange={(e) => setThreePlId(e.target.value)} disabled={busy}>
                    <option value="">Pick a 3PL lorry</option>
                    {threePl.map((l) => <option key={l.id} value={l.id}>{l.plate}</option>)}
                  </select>
                  <Button variant="secondary" onClick={to3pl} disabled={busy || !threePlId}>Move to 3PL</Button>
                </div>
              )}
            </section>
          </div>
        )}
        <div className="border-t border-border p-3 text-[11px] text-ink-muted">
          Estimates, no map charge: from the lorry's live position (else its warehouse), straight line x 1.3 at 35 km/h, 30 min a stop. Sets on a lorry are not counted here.
        </div>
      </div>
    </div>,
    document.body,
  );
}
