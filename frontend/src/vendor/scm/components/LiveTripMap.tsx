
import { useEffect, useRef, useState } from 'react';
import { APIProvider, Map, useMap } from '@vis.gl/react-google-maps';
import { fmtTime } from '@2990s/shared';
import type { TripLocation } from '../lib/trip-locations-queries';
import { trailStyle } from '../lib/fleet-map-view';
import { LORRY_ICON_PX, lorryTopIconUrl } from '../lib/lorry-icon';

export type LiveMarker = {
  location: TripLocation;
  label: string;
  stale: boolean;
  heading: number | null;
  ignition: boolean | null;
};

/* A lorry's driven path today, drawn under its pin (owner 2026-11-10). */
export type LiveTrail = { key: string; path: Array<{ lat: number; lng: number }> };
const NO_TRAILS: LiveTrail[] = [];

/** Map look, one colour per lorry (keyed by `location.tripId` / trail key) and the picked lorry (owner 2026-12-04). */
export type LiveMapView = { styles: google.maps.MapTypeStyle[]; colourOf: (key: string) => string; picked: string | null };

function TrailsOverlay({ trails, view }: { trails: LiveTrail[]; view: LiveMapView | null }) {
  const map = useMap();
  useEffect(() => {
    if (!map || typeof google === 'undefined') return;
    const lines = trails
      .filter((t) => t.path.length >= 2)
      .map((t) => new google.maps.Polyline({
        path: t.path,
        map,
        ...(view ? trailStyle(view.colourOf(t.key), t.key, view.picked) : { strokeColor: '#475569', strokeOpacity: 0.8, strokeWeight: 4, zIndex: 1 }),
      }));
    return () => { for (const l of lines) l.setMap(null); };
  }, [map, trails, view]);

  const picked = view?.picked ?? null;
  const pickedPath = trails.find((t) => t.key === picked)?.path;
  const fittedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!picked) { fittedRef.current = null; return; }
    if (!map || typeof google === 'undefined' || !pickedPath || pickedPath.length < 2) return;
    const fitKey = `${picked}|${pickedPath[0]!.lat},${pickedPath[0]!.lng}`;
    if (fittedRef.current === fitKey) return;
    const bounds = new google.maps.LatLngBounds();
    for (const p of pickedPath) bounds.extend(p);
    map.fitBounds(bounds, 64);
    fittedRef.current = fitKey;
  }, [map, picked, pickedPath]);
  return null;
}

/** Pin numbers follow the order of `markers`, so a list in the same order can show the same number. */
export function markerCard(n: number, m: LiveMarker): HTMLElement {
  const box = document.createElement('div');
  box.style.cssText = 'font: 13px/1.4 system-ui, sans-serif; color: #111827';
  const title = document.createElement('div');
  title.style.fontWeight = '700';
  title.textContent = `${n}. ${m.label}`;
  const when = document.createElement('div');
  when.textContent = `Last seen ${fmtTime(m.location.recordedAt)}${m.stale ? ' (stale)' : ''}`;
  box.append(title, when);
  return box;
}

function MarkersOverlay({ markers, view }: { markers: LiveMarker[]; view: LiveMapView | null }) {
  const map = useMap();
  const objectsRef = useRef<Array<{ setMap: (m: google.maps.Map | null) => void }>>([]);
  const fittedRef = useRef(false);
  const infoRef = useRef<google.maps.InfoWindow | null>(null);

  useEffect(() => {
    if (!map || typeof google === 'undefined') return;
    for (const o of objectsRef.current) o.setMap(null);
    objectsRef.current = [];
    infoRef.current ??= new google.maps.InfoWindow();
    const info = infoRef.current;

    const bounds = new google.maps.LatLngBounds();
    let n = 0;
    for (const m of markers) {
      const p = { lat: m.location.lat, lng: m.location.lng };
      bounds.extend(p);
      n += 1;
      const key = m.location.tripId;
      const fill = view ? view.colourOf(key) : m.stale ? '#d97706' : '#2563eb';
      const faded = view?.picked != null && view.picked !== key;
      const marker = new google.maps.Marker({
        position: p,
        map,
        title: `${m.label}${m.stale ? ' (stale)' : ''}`,
        label: { text: `${n} · ${m.label}`, color: m.ignition === false ? '#4b5563' : fill, fontWeight: 'bold', fontSize: '11px', className: 'map-halo-label' },
        opacity: faded ? 0.35 : 1,
        zIndex: faded ? 0 : 2,
        icon: {
          url: lorryTopIconUrl(fill, m.heading, m.ignition === false ? 'off' : m.stale ? 'plain' : 'live'),
          scaledSize: new google.maps.Size(LORRY_ICON_PX, LORRY_ICON_PX),
          anchor: new google.maps.Point(LORRY_ICON_PX / 2, LORRY_ICON_PX / 2),
          labelOrigin: new google.maps.Point(LORRY_ICON_PX / 2, LORRY_ICON_PX + 6),
        },
      });
      marker.addListener('click', () => {
        info.setContent(markerCard(n, m));
        info.open({ map, anchor: marker });
      });
      objectsRef.current.push(marker);

      if (m.location.accuracyM && m.location.accuracyM > 0) {
        const circle = new google.maps.Circle({
          map,
          center: p,
          radius: m.location.accuracyM,
          strokeColor: m.stale ? '#d97706' : '#2563eb',
          strokeOpacity: 0.4,
          strokeWeight: 1,
          fillColor: m.stale ? '#d97706' : '#2563eb',
          fillOpacity: 0.08,
        });
        objectsRef.current.push(circle);
      }
    }

    if (!bounds.isEmpty() && !fittedRef.current && view?.picked == null) {
      map.fitBounds(bounds, 64);
      if (n <= 1) map.setZoom(14);
      fittedRef.current = true;
    }

    return () => {
      for (const o of objectsRef.current) o.setMap(null);
      objectsRef.current = [];
    };
  }, [map, markers, view]);

  return null;
}

export function LiveTripMap({
  apiKey,
  markers,
  trails = NO_TRAILS,
  height = 320,
  view,
}: {
  apiKey: string;
  markers: LiveMarker[];
  trails?: LiveTrail[];
  height?: number;
  view: LiveMapView | null;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div className="flex items-center justify-center rounded-lg border border-dashed border-border bg-surface-dim px-4 text-center text-[12.5px] text-ink-muted" style={{ height }}>
        The map could not load. Check that VITE_GOOGLE_MAPS_API_KEY is valid and its referrer
        restriction allows this site.
      </div>
    );
  }

  const first = markers[0]?.location;
  const center = first ? { lat: first.lat, lng: first.lng } : { lat: 3.139, lng: 101.6869 };

  return (
    <div className="relative overflow-hidden rounded-lg border border-border">
      <APIProvider apiKey={apiKey} onError={() => setFailed(true)}>
        <Map
          defaultCenter={center}
          defaultZoom={11}
          gestureHandling="greedy"
          disableDefaultUI={false}
          style={{ width: '100%', height }}
          styles={view?.styles}
        >
          <TrailsOverlay trails={trails} view={view} />
          <MarkersOverlay markers={markers} view={view} />
        </Map>
      </APIProvider>
      {markers.length === 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-surface/85 px-3 py-2 text-center text-[12px] text-ink-muted">
          Waiting for the driver&apos;s first location. Tracking starts when the driver opens the
          delivery page and the trip is in progress.
        </div>
      )}
    </div>
  );
}
