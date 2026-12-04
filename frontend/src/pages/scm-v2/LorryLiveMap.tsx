
import { fmtTime } from '@2990s/shared';
import { Link } from 'react-router-dom';
import { fmtSen } from '../../../../shared/src/vendor/shared/format';
import { PageHeader } from '../../components/Layout';
import { useMemo } from 'react';
import { LorryKmDaily } from './LorryKmDaily';
import { LiveTripMap, type LiveMarker, type LiveTrail } from '../../vendor/scm/components/LiveTripMap';
import { useLorryRoadTracks } from '../../vendor/scm/lib/lorry-road-track';
import { todayMY } from '../../../../shared/src/vendor/shared/format';
import { useLorryKmCost, useLorryPositions, type LorryKmCost, type LorryPosition } from '../../vendor/scm/lib/lorries-queries';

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
  const roads = useLorryRoadTracks(mapsKey ? positions.map((p) => p.lorry_id) : [], todayMY());
  const roadsKey = roads.map((r) => r.dataUpdatedAt).join(',');
  const trails: LiveTrail[] = useMemo(
    () => roads.flatMap((r, i) => (r.data && positions[i] ? [{ key: positions[i].lorry_id, path: r.data.path }] : [])),
    [roadsKey, positions],
  );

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
  })), [positions]);

  return (
    <div>
      {embedded ? (
        <p className="text-[13px] text-ink-muted">GPS trackers (Velocity and iTrack), updated every 5 min. Grey line: where each lorry drove today, along the roads. The number on a pin is the # in the table below; click a pin to see the lorry. Lorries with no tracker, or no position in 24 h, are not shown.</p>
      ) : (
        <PageHeader
          dense
          eyebrow="Delivery · TMS"
          title="Lorry Live Map"
          description="GPS trackers (Velocity and iTrack), updated every 5 min. Grey line: where each lorry drove today, along the roads. The number on a pin is the # in the table below; click a pin to see the lorry. Lorries with no tracker, or no position in 24 h, are not shown."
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
              <LiveTripMap apiKey={mapsKey} markers={markers} trails={trails} height={420} />
            ) : (
              <p className="text-[12px] text-ink-muted">Map key not configured; the table below still lists every position.</p>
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
                        <span className={`grid h-6 w-6 place-items-center rounded-full text-[12px] font-bold text-white ${isStale(p) ? 'bg-[#d97706]' : 'bg-[#2563eb]'}`}>{i + 1}</span>
                      </td>
                      <td className="px-3 py-2 font-semibold text-ink">{p.plate}</td>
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
