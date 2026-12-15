import { cabColor } from './last-mile-map-model';

/** On-screen size of the map lorry icon in px (square image; the lorry turns inside it). */
export const LORRY_ICON_PX = 52;

/** Box colour of a lorry whose engine is off (owner 2026-12-11: engine off shows grey). */
export const LORRY_OFF_COLOR = '#9aa0a6';

export type LorryIconState = 'live' | 'off' | 'plain';

/** Engine off only when the tracker says so; unknown ignition stays in colour. */
export function lorryStateOf(v: { ignition?: boolean | null }): Exclude<LorryIconState, 'plain'> {
  return v.ignition === false ? 'off' : 'live';
}

/** The top-down 3D lorry (owner pick 2026-12-11, design "C+"): box in `color`, white cab, nose to `heading` degrees (0 = north). */
export function lorryTopSvg(color: string, heading: number | null, state: LorryIconState): string {
  const box = state === 'off' ? LORRY_OFF_COLOR : color;
  const cab = cabColor(box);
  const glow = state === 'live' ? `<circle cx="0" cy="0" r="40" fill="${box}" fill-opacity="0.18"/>` : '';
  const turn = Math.round(heading ?? 0);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-50 -50 100 100" width="100" height="100">
<defs>
<linearGradient id="bs" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#000" stop-opacity=".22"/><stop offset=".18" stop-color="#fff" stop-opacity=".18"/><stop offset=".55" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".25"/></linearGradient>
<linearGradient id="gl" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".28"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<linearGradient id="gs" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#e8f3fb"/><stop offset="1" stop-color="#7fa6c4"/></linearGradient>
<linearGradient id="ct" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#9aa3ad"/><stop offset=".35" stop-color="#f4f6f8"/><stop offset=".65" stop-color="#f4f6f8"/><stop offset="1" stop-color="#9aa3ad"/></linearGradient>
</defs>
${glow}
<g transform="rotate(${turn}) translate(0 1)">
<ellipse cx="2" cy="4" rx="17" ry="40" fill="rgba(0,0,0,.25)"/>
<rect x="-14.5" y="-31" width="4" height="9" rx="1.5" fill="#1b1d20"/><rect x="10.5" y="-31" width="4" height="9" rx="1.5" fill="#1b1d20"/>
<rect x="-15" y="16" width="4.5" height="9" rx="1.5" fill="#1b1d20"/><rect x="10.5" y="16" width="4.5" height="9" rx="1.5" fill="#1b1d20"/>
<rect x="-15" y="27" width="4.5" height="9" rx="1.5" fill="#1b1d20"/><rect x="10.5" y="27" width="4.5" height="9" rx="1.5" fill="#1b1d20"/>
<rect x="-9.5" y="-10.5" width="25" height="54" rx="2" fill="${box}"/><rect x="-9.5" y="-10.5" width="25" height="54" rx="2" fill="rgba(0,0,0,.5)"/>
<rect x="-12.5" y="-14" width="25" height="54" rx="2" fill="${box}"/><rect x="-12.5" y="-14" width="25" height="54" rx="2" fill="url(#bs)"/>
<rect x="-10" y="-12" width="9" height="50" rx="1.5" fill="url(#gl)"/>
<path d="M -9 -6 H 9 M -9 4 H 9 M -9 14 H 9 M -9 24 H 9" stroke="rgba(0,0,0,.18)" stroke-width="1"/>
<path d="M -9 -5 H 9 M -9 5 H 9 M -9 15 H 9 M -9 25 H 9" stroke="rgba(255,255,255,.28)" stroke-width="1"/>
<rect x="-12.5" y="37" width="25" height="3" fill="rgba(0,0,0,.25)"/>
<rect x="-12.5" y="-14" width="25" height="54" rx="2" fill="none" stroke="#fff" stroke-width="1.6"/>
<rect x="-11.5" y="-18" width="23" height="5" rx="1" fill="#2a2d31"/>
<path d="M -8 -15 L -8 -31 Q -8 -38 -1 -39 L 7 -39 Q 14 -38 14 -31 L 14 -15 Z" fill="#5d6670"/>
<path d="M -11 -18 L -11 -34 Q -11 -41 -4 -42 L 4 -42 Q 11 -41 11 -34 L 11 -18 Z" fill="url(#ct)" stroke="#fff" stroke-width="1.6"/>
<path d="M -9 -36 Q 0 -40 9 -36 L 8 -30 Q 0 -32 -8 -30 Z" fill="url(#gs)"/>
<rect x="-7.5" y="-28" width="15" height="9" rx="2" fill="${cab}"/><rect x="-6" y="-26.5" width="12" height="6" rx="1.5" fill="rgba(255,255,255,.18)"/>
<path d="M -11 -30 L -16 -31 L -16 -27 L -11 -27.5" fill="#2a2d31"/><path d="M 11 -30 L 16 -31 L 16 -27 L 11 -27.5" fill="#2a2d31"/>
<rect x="-9" y="-43" width="4" height="1.6" rx=".8" fill="#ffe9a8"/><rect x="5" y="-43" width="4" height="1.6" rx=".8" fill="#ffe9a8"/>
</g>
</svg>`;
}

/** The lorry as an image url for a map marker. */
export function lorryTopIconUrl(color: string, heading: number | null, state: LorryIconState): string {
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(lorryTopSvg(color, heading, state))}`;
}

/** The text under the lorry: plate and how fresh the fix is, or that the engine is off. */
export function lorryTagText(label: string, recordedAt: string, state: LorryIconState, now: number): string {
  if (state === 'off') return `${label} · Engine off`;
  const min = Math.max(0, Math.round((now - Date.parse(recordedAt)) / 60_000));
  return `${label} · ${min} min`;
}

/**
 * The lorry on the Last Mile fleet map (owner 2026-12-15): a 3D box lorry seen from the front quarter, its box in the lorry's colour.
 * It never turns, so a small badge with an arrow shows the heading; grey with no badge when the engine is off.
 */
export function lorryBoxSvg(color: string, heading: number | null, state: LorryIconState): string {
  const off = state === 'off';
  const box = off ? LORRY_OFF_COLOR : color;
  const cab = off ? '#d5d8dc' : '#f6f8fa';
  const cabFront = off ? '#c3c7cc' : '#dde3e9';
  const badge = off || heading == null
    ? ''
    : `<g transform="translate(53 11)"><circle r="7.5" fill="${box}" stroke="#fff" stroke-width="1.6"/><path d="M 0 -4.6 L 3.6 3.4 L 0 1.5 L -3.6 3.4 Z" fill="#fff" transform="rotate(${Math.round(heading)})"/></g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
<ellipse cx="32" cy="53" rx="26" ry="4.5" fill="#000" fill-opacity=".22"/>
<g stroke="#fff" stroke-width="1.3" stroke-linejoin="round">
<polygon points="5,20 36,16 41,13 11,16.5" fill="${box}"/>
<polygon points="5,20 36,16 36,44 5,44" fill="${box}"/>
<polygon points="36,16 41,13 41,40 36,44" fill="${box}"/>
<polygon points="37,25 48,24 52,31 52,44 37,44" fill="${cab}"/>
<polygon points="48,24 55,23 59,30 59,42 52,44 52,31" fill="${cabFront}"/>
</g>
<polygon points="5,20 36,16 41,13 11,16.5" fill="#fff" fill-opacity=".38"/>
<polygon points="36,16 41,13 41,40 36,44" fill="#000" fill-opacity=".28"/>
<polygon points="5,36 36,35 36,44 5,44" fill="#000" fill-opacity=".1"/>
<path d="M 15 18.9 V 43.5 M 25.5 17.5 V 43.5" stroke="#fff" stroke-opacity=".3" stroke-width=".9" fill="none"/>
<polygon points="39,27 47,26.4 50.3,31.6 39,32.2" fill="#22313f"/>
<polygon points="49.6,25.5 54.9,24.8 58,30.2 52.9,31.3" fill="#2f4356"/>
<polygon points="52,40.5 59,38.8 59,42.2 52,44.4" fill="#39424c"/>
<circle cx="56.6" cy="36.6" r="1.5" fill="${off ? '#9aa0a6' : '#ffe9a8'}"/>
<rect x="6" y="43.4" width="46" height="3" rx="1" fill="#2a2f35"/>
<circle cx="14.5" cy="48" r="5.2" fill="#1b1d20"/><circle cx="14.5" cy="48" r="2" fill="#c9ced4"/>
<circle cx="44" cy="48" r="5.2" fill="#1b1d20"/><circle cx="44" cy="48" r="2" fill="#c9ced4"/>
${badge}</svg>`;
}

/** lorryBoxSvg as a marker icon URL. */
export function lorryBoxUrl(color: string, heading: number | null, state: LorryIconState): string {
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(lorryBoxSvg(color, heading, state))}`;
}
