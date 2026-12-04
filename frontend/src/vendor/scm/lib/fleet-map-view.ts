/** Light grey map for Coverage & Fleet (owner 2026-12-04): pale land, white roads, road names kept, POI and transit hidden. */
export const LIGHT_GREY_MAP_STYLES = [
  { elementType: 'geometry', stylers: [{ color: '#f5f5f5' }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#616161' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#dadada' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#9e9e9e' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#c9d6e3' }] },
];

const PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#0891b2', '#db2777', '#65a30d', '#4f46e5', '#0f766e', '#be123c'];

/** A lorry's colour by its # on the Live map, shared by pin, badge and route (owner 2026-12-04). */
export const lorryColour = (index: number): string => PALETTE[index % PALETTE.length]!;

export const FADED = '#cbd5e1';

/** How a route line draws when one lorry is picked: the picked one bold, the others faded; all in colour when none is picked. */
export function trailStyle(colour: string, key: string, picked: string | null) {
  if (picked == null) return { strokeColor: colour, strokeOpacity: 0.85, strokeWeight: 4, zIndex: 1 };
  if (key === picked) return { strokeColor: colour, strokeOpacity: 1, strokeWeight: 6, zIndex: 3 };
  return { strokeColor: FADED, strokeOpacity: 0.6, strokeWeight: 3, zIndex: 0 };
}

/**
 * GPS km against Google's planned km over the days that have both (owner 2026-12-04).
 * Days with only one figure are left out, so an unplanned day does not count as "over plan".
 */
export function kmVsPlan(gpsKm: ReadonlyArray<number | null>, googleM: ReadonlyArray<number | null>): { extraKm: number; pct: number } | null {
  let gps = 0;
  let plan = 0;
  gpsKm.forEach((k, i) => {
    const g = googleM[i];
    if (k == null || g == null || g <= 0) return;
    gps += k;
    plan += g / 1000;
  });
  if (plan === 0) return null;
  return { extraKm: gps - plan, pct: ((gps - plan) / plan) * 100 };
}

export function fmtVsPlan(v: { extraKm: number; pct: number }): string {
  const sign = v.extraKm >= 0 ? '+' : '−';
  return `${sign}${Math.abs(v.extraKm).toFixed(1)} km (${sign}${Math.abs(Math.round(v.pct))}%)`;
}
