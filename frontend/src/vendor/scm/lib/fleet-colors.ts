
/** A hand-picked, high-contrast palette for the first runs of a day. Later runs
 *  get generated colours from routeColorAt, so no two runs share one. */
export const FLEET_ROUTE_COLORS: readonly string[] = [
  '#1d4ed8',
  '#b91c1c',
  '#047857',
  '#7e22ce',
  '#c2410c',
  '#0e7490',
  '#be185d',
  '#4d7c0f',
  '#a16207',
  '#334155',
];

function hslHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): string => {
    const k = (n + h / 30) % 12;
    const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function generatedColor(n: number): string {
  const hue = (n * 137.508 + 20) % 360;
  const light = [0.34, 0.42, 0.28][Math.floor(n / 360) % 3] + (Math.floor(n / 1080) % 5) * 0.01;
  return hslHex(hue, 0.75, light);
}

const issued: string[] = [...FLEET_ROUTE_COLORS];
const issuedSet = new Set(issued);
let nextGenerated = 0;

/** The colour of the i-th run (0-based). Palette first, then golden-angle hues
 *  in deep tones, skipping any already issued; never repeats (owner decision:
 *  no colour reuse, HC-0050). */
export function routeColorAt(i: number): string {
  while (issued.length <= i) {
    const c = generatedColor(nextGenerated);
    nextGenerated += 1;
    if (issuedSet.has(c)) continue;
    issuedSet.add(c);
    issued.push(c);
  }
  return issued[i];
}

/**
 * Assign a stable colour to each trip id, in the ORDER given (the backend already
 * orders trips by trip_no deterministically). PURE. Returns a Map so a lookup is
 * O(1) for the map overlay, the panel and the run-sheet alike.
 */
export function assignRouteColors(tripIds: string[]): Map<string, string> {
  const out = new Map<string, string>();
  let i = 0;
  for (const id of tripIds) {
    if (out.has(id)) continue;
    out.set(id, routeColorAt(i));
    i += 1;
  }
  return out;
}

/** The colour for one trip, falling back to the first palette entry when the id
 *  is unknown (never undefined — a marker always has a colour). */
export function routeColorFor(colors: Map<string, string>, tripId: string): string {
  return colors.get(tripId) ?? FLEET_ROUTE_COLORS[0];
}
