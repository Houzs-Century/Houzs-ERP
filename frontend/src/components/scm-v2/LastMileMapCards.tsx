import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMap } from '@vis.gl/react-google-maps';
import { X } from 'lucide-react';
import { fmtTime } from '../../../../shared/src/vendor/shared/format';
import type { MapRoute } from '../../vendor/scm/lib/delivery-map-model';
import type { VehiclePosition } from '../../vendor/scm/lib/vehicle-positions';

/** The lorry card on the Last Mile map: shown while a lorry marker is hovered, kept open after a click. */
export function LorryMapCard({ vehicle, route, pinned, onClose, onOpen }: {
  vehicle: VehiclePosition;
  route: MapRoute | null;
  pinned: boolean;
  onClose: () => void;
  onOpen: (() => void) | null;
}) {
  const minsAgo = Math.max(0, Math.round((Date.now() - Date.parse(vehicle.recordedAt)) / 60_000));
  return (
    <div className="absolute left-2 top-2 w-[240px] rounded-md border border-border bg-surface/95 px-3 py-2 shadow-sm">
      <div className="flex items-center gap-2">
        {route && <span className="inline-block h-3 w-3 flex-none rounded-full" style={{ background: route.color }} />}
        <span className="flex-1 text-[13px] font-bold text-ink">{vehicle.label}</span>
        {pinned && (
          <button type="button" onClick={onClose} aria-label="Close lorry card" className="rounded p-0.5 text-ink-muted hover:bg-surface-raised hover:text-ink">
            <X size={13} />
          </button>
        )}
      </div>
      {route?.crewLabel && <div className="text-[12px] text-ink">{route.crewLabel}</div>}
      {route?.total != null && (
        <div className="text-[11.5px] text-ink-secondary">
          Delivered <span className="font-semibold text-ink">{route.delivered ?? 0}</span>/{route.total}
        </div>
      )}
      <div className="text-[11.5px] text-ink-secondary">
        {vehicle.source === 'gps' ? 'Tracker' : 'Phone'} fix {fmtTime(vehicle.recordedAt)} ({minsAgo} min ago)
        {vehicle.speedKmh != null ? ` · ${Math.round(vehicle.speedKmh)} km/h` : ''}
      </div>
      {route?.roadLabel && <div className="text-[11.5px] tabular-nums text-ink-secondary">Google: {route.roadLabel}</div>}
      {onOpen && (
        <button type="button" onClick={onOpen} className="mt-1.5 rounded border border-border px-2 py-0.5 text-[11.5px] font-semibold text-accent hover:bg-surface-raised">
          Open in Fleet Health
        </button>
      )}
    </div>
  );
}

/** Shows its children beside a map point, on the side with more room. It lives inside the map, so it follows the map into full screen (owner 2026-12-10: the bottom-left card was out of sight there). */
export function NearPoint({ lat, lng, children }: { lat: number; lng: number; children: ReactNode }) {
  const map = useMap();
  const [host] = useState(() => {
    const el = document.createElement('div');
    el.style.position = 'absolute';
    el.style.pointerEvents = 'none';
    return el;
  });
  useEffect(() => {
    if (!map) return;
    const ov = new google.maps.OverlayView();
    ov.onAdd = () => { ov.getPanes()?.floatPane.appendChild(host); };
    ov.draw = () => {
      const proj = ov.getProjection();
      const at = new google.maps.LatLng(lat, lng);
      const pane = proj.fromLatLngToDivPixel(at);
      const box = proj.fromLatLngToContainerPixel(at);
      if (!pane || !box) return;
      const div = map.getDiv();
      const left = box.x > div.clientWidth / 2;
      const up = box.y > div.clientHeight / 2;
      host.style.left = `${pane.x}px`;
      host.style.top = `${pane.y}px`;
      host.style.transform = `translate(${left ? 'calc(-100% - 18px)' : '18px'}, ${up ? 'calc(-100% + 12px)' : '-12px'})`;
    };
    ov.onRemove = () => { host.remove(); };
    ov.setMap(map);
    return () => ov.setMap(null);
  }, [map, host, lat, lng]);
  return createPortal(children, host);
}
