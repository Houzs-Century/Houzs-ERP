import { roadmapDeclutterStyles } from './delivery-map-model';

/** Light grey map for Coverage & Fleet (owner 2026-12-04): pale land, white roads, road names kept, POI and transit hidden. */
export const LIGHT_GREY_MAP_STYLES = [
  ...roadmapDeclutterStyles(true),
  { elementType: 'geometry', stylers: [{ color: '#f5f5f5' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#616161' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#dadada' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#9e9e9e' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#c9d6e3' }] },
];

/** Day map of the Last Mile fleet view: warm ivory land, sage water, pale-gold highways, POI and transit hidden. */
export const FLEET_DAY_MAP_STYLES = [
  ...roadmapDeclutterStyles(true),
  { elementType: 'geometry', stylers: [{ color: '#f4f1ea' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#4f5b55' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#f4f1ea' }, { weight: 3 }] },
  { featureType: 'landscape.natural', elementType: 'geometry', stylers: [{ color: '#ebe8dd' }] },
  { featureType: 'administrative', elementType: 'geometry.stroke', stylers: [{ color: '#c9c2b1' }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.country', elementType: 'labels.text.fill', stylers: [{ color: '#27332e' }] },
  { featureType: 'administrative.province', elementType: 'labels.text.fill', stylers: [{ color: '#7b6a48' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#e3ded1' }] },
  { featureType: 'road.highway', elementType: 'geometry.fill', stylers: [{ color: '#ecdcb9' }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: '#d4bd8c' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#8b8f85' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#c3d6d1' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#6f8b85' }] },
];

/** Night map for the dark theme: deep forest land, near-black water, bronze highways, pale labels, POI and transit hidden. */
export const NIGHT_LAND = '#13211c';
export const DARK_MAP_STYLES = [
  ...roadmapDeclutterStyles(true),
  { elementType: 'geometry', stylers: [{ color: NIGHT_LAND }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#b7c2bb' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: NIGHT_LAND }, { weight: 3 }] },
  { featureType: 'landscape.natural', elementType: 'geometry', stylers: [{ color: '#162720' }] },
  { featureType: 'administrative', elementType: 'geometry.stroke', stylers: [{ color: '#35483f' }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.country', elementType: 'labels.text.fill', stylers: [{ color: '#e6ead9' }] },
  { featureType: 'administrative.province', elementType: 'labels.text.fill', stylers: [{ color: '#c9a868' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#21332c' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#192822' }] },
  { featureType: 'road.highway', elementType: 'geometry.fill', stylers: [{ color: '#6b5732' }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: '#3b3221' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#80908a' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#0a1512' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#4f6b63' }] },
];

const HIDE_LABELS = { elementType: 'labels', stylers: [{ visibility: 'off' }] };

/** The base map of the Last Mile fleet view: ivory by day, forest night in the dark theme; names follow the Labels tick. */
export function fleetMapStyles(dark: boolean, labelsOn: boolean) {
  const base = dark ? DARK_MAP_STYLES : FLEET_DAY_MAP_STYLES;
  return labelsOn ? base : [...base, HIDE_LABELS];
}

const PALETTE = ['#2563eb', '#dc2626', '#15803d', '#9333ea', '#0e7490', '#db2777', '#4d7c0f', '#4f46e5', '#0f766e', '#be123c'];

const hslHex = (h: number, s: number, l: number): string => {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const v = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
};

/** WCAG contrast of a #rrggbb colour against white. */
export function contrastWithWhite(hex: string): number {
  const lin = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
  return 1.05 / (lum + 0.05);
}

/**
 * A lorry's colour by its # on the Live map, shared by pin, badge and route.
 * Never reused (owner 2026-12-04): past the 10 hand-picked colours, each # gets the next golden-angle hue,
 * darkened until white text on it passes AA (4.5:1).
 */
export function lorryColour(index: number): string {
  if (index < PALETTE.length) return PALETTE[index]!;
  const hue = (index * 137.508) % 360;
  const sat = index % 2 === 0 ? 70 : 55;
  for (let l = 48; l > 0; l -= 1) {
    const hex = hslHex(hue, sat, l);
    if (contrastWithWhite(hex) >= 4.5) return hex;
  }
  return hslHex(hue, sat, 20);
}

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
