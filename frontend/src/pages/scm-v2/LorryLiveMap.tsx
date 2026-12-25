
import { fmtTime } from '@2990s/shared';
import { Link, useSearchParams } from 'react-router-dom';
import { fmtSen } from '../../../../shared/src/vendor/shared/format';
import { PageHeader } from '../../components/Layout';
import { useMemo } from 'react';
import { LorryKmDaily } from './LorryKmDaily';
import { LiveTripMap, type LiveMapView, type LiveMarker, type LiveTrail } from '../../vendor/scm/components/LiveTripMap';
import { DateField } from '../../vendor/scm/components/DateField';
import { LIGHT_GREY_MAP_STYLES, lorryColour } from '../../vendor/scm/lib/fleet-map-view';
import { useLorryRoadTracks } from '../../vendor/scm/lib/lorry-road-track';
import { todayMY } from '../../../../shared/src/vendor/shared/format';
import { useLorries, useLorryKmCost, useLorryPositions, type LorryKmCost, type LorryPosition } from '../../vendor/scm/lib/lorries-queries';

const STALE_MS = 15 * 60_000;

function ago(iso: string): string {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  return `${Math.floor(mins / 60)} h ${mins % 60} min ago`;
}

const isStale = (p: LorryPosition) => Date.now() - Date.parse(p.recorded_at) > STALE_MS;

function KmCostCells({ kc }: { kc: LorryKmCost | undefined }) {
  return (
    <>
      <td className="px-3 py-2 text-right tabular-nums">{kc ? `${kc.km.toFixed(1)} km` : '—'}</td>
      <td className="px-3 py-2 text-right tabular-nums">
        {kc?.cost_sen != null ? fmtSen(kc.cost_sen) : kc ? (
          <Link className="text-accent underline-offset-2 hover:underline" to="/scm/fleet">set RM/km</Link>
        ) : '—'}
      </td>
    </>
  );
}

/** `embedded`: shown inside Coverage & Fleet or Fleet Health (owner 2026-11-08), which carry their own header. */
export function LorryLiveMap({ embedded }: { embedded: boolean }) {
  const q = useLorryPositions(true);
  const positions = useMemo(() => q.data ?? [], [q.data]);
  const kmCost = new Map((useLorryKmCost().data ?? []).map((k) => [k.lorry_id, k]));
  const mapsKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;
  const [params, setParams] = useSearchParams();
  const today = todayMY();
  const picked = params.get('mapLorry') || null;
  const date = params.get('mapDate') || today;
  const set = (key: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(key, v); else n.delete(key); return n; }, { replace: true });
  const lorries = useLorries();
  const trailIds = useMemo(() => {
    const ids = positions.map((p) => p.lorry_id);
    return picked && !ids.includes(picked) ? [...ids, picked] : ids;
  }, [positions, picked]);
  const roads = useLorryRoadTracks(mapsKey ? trailIds : [], date);
  const roadsKey = roads.map((r) => r.dataUpdatedAt).join(',');
  const trails: LiveTrail[] = useMemo(
    () => roads.flatMap((r, i) => (r.data && trailIds[i] ? [{ key: trailIds[i], path: r.data.path }] : [])),
    [roadsKey, trailIds],
  );
  const view: LiveMapView = useMemo(() => {
    const index = new Map(trailIds.map((id, i) => [id, i]));
    return { styles: LIGHT_GREY_MAP_STYLES, colourOf: (id) => lorryColour(index.get(id) ?? 0), picked };
  }, [trailIds, picked]);

  const markers: LiveMarker[] = useMemo(() => positions.map((p) => ({
    location: {
      tripId: p.lorry_id,
      driverId: null,
      lat: p.lat,
      lng: p.lng,
      accuracyM: null,
      recordedAt: p.recorded_at,
      receivedAt: p.received_at,
    },
    label: p.plate,
    stale: isStale(p),
    heading: p.heading,
    ignition: p.ignition,
  })), [positions]);

  return (
    <div>
      {embedded ? (
        <p className="text-[13px] text-ink-muted">GPS trackers (Velocity and iTrack), updated every 5 min. Pins: where each lorry is now. Line: where it drove on the chosen date, along the roads, in the lorry's colour. Pick a lorry to show its route and fade the others. The number on a pin is the # in the table below; click a pin to see the lorry. Lorries with no tracker, or no position in 24 h, are not shown.</p>
      ) : (
        <PageHeader
          dense
          eyebrow="Delivery · TMS"
          title="Lorry Live Map"
          description="GPS trackers (Velocity and iTrack), updated every 5 min. Pins: where each lorry is now. Line: where it drove on the chosen date, along the roads, in the lorry's colour. Pick a lorry to show its route and fade the others. The number on a pin is the # in the table below; click a pin to see the lorry. Lorries with no tracker, or no position in 24 h, are not shown."
        />
      )}
      <div className={embedded ? 'space-y-4 pt-3' : 'space-y-4 p-4'}>
        {q.isLoading ? (
          <p className="text-[13px] text-ink-muted">Loading positions…</p>
        ) : q.isError ? (
          <p className="text-[13px] text-red-600 dark:text-red-300">Could not load positions. Refresh to try again.</p>
        ) : positions.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border bg-surface-dim px-4 py-6 text-center text-[13px] text-ink-muted">
            No lorry positions in the last 24 hours.
          </p>
        ) : (
          <>
            {mapsKey ? (
              <>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-1.5 text-[12px] text-ink-muted">Lorry
                    <select
                      aria-label="Lorry"
                      className="rounded-md border border-border bg-surface px-2 py-1 text-[13px] text-ink"
                      value={picked ?? ''}
                      onChange={(e) => set('mapLorry', e.target.value)}
                    >
                      <option value="">All lorries</option>
                      {(lorries.data ?? []).map((l) => <option key={l.id} value={l.id}>{l.plate}</option>)}
                    </select>
                  </label>
                  <label className="flex items-center gap-1.5 text-[12px] text-ink-muted">Route date
                    <DateField aria-label="Route date" value={date} max={today} onChange={(v) => set('mapDate', v === today ? '' : v)} />
                  </label>
                  {lorries.isError && <span className="text-[12px] text-red-600 dark:text-red-300">Lorry list could not load.</span>}
                </div>
                <LiveTripMap apiKey={mapsKey} markers={markers} trails={trails} height={420} view={view} />
              </>
            ) : (
              <p className="text-[12px] text-ink-muted">The map is not set up yet. Ask IT. The table below still lists every lorry.</p>
            )}
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-[13px]">
                <thead className="bg-surface-dim text-left text-[11px] uppercase tracking-wide text-ink-muted">
                  <tr>
                    <th className="px-3 py-2" title="The number on the map pin">#</th>
                    <th className="px-3 py-2">Lorry</th>
                    <th className="px-3 py-2">Last seen</th>
                    <th className="px-3 py-2">Speed</th>
                    <th className="px-3 py-2">Engine</th>
                    <th className="px-3 py-2">Where</th>
                    <th className="px-3 py-2 text-right">Km today</th>
                    <th className="px-3 py-2 text-right">Cost today</th>
                  </tr>
                </thead>
                <tbody>
                  {positions.map((p, i) => (
                    <tr key={p.lorry_id} className="border-t border-border">
                      <td className="px-3 py-2">
                        <span
                          className={`grid h-6 w-6 place-items-center rounded-full text-[12px] font-bold text-white ${isStale(p) ? 'ring-2 ring-[#d97706]' : ''}`}
                          style={{ backgroundColor: view.colourOf(p.lorry_id) }}
                        >{i + 1}</span>
                      </td>
                      <td className="px-3 py-2 font-semibold">
                        <Link className="text-accent underline-offset-2 hover:underline" to={`/fleet-health/${p.lorry_id}`}>{p.plate}</Link>
                      </td>
                      <td className={isStale(p) ? 'px-3 py-2 text-amber-600 dark:text-amber-300' : 'px-3 py-2 text-ink-secondary'}>
                        {ago(p.recorded_at)}
                        <span className="ml-1 text-ink-muted">({fmtTime(p.recorded_at)})</span>
                      </td>
                      <td className="px-3 py-2">{p.speed_kmh == null ? '—' : `${Math.round(p.speed_kmh)} km/h`}</td>
                      <td className="px-3 py-2">{p.ignition == null ? '—' : p.ignition ? 'On' : 'Off'}</td>
                      <td className="px-3 py-2">
                        <a
                          className="text-accent underline-offset-2 hover:underline"
                          href={`https://www.google.com/maps?q=${p.lat},${p.lng}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {p.street || `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`}
                        </a>
                      </td>
                      <KmCostCells kc={kmCost.get(p.lorry_id)} />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <LorryKmDaily />
      </div>
    </div>
  );
}
