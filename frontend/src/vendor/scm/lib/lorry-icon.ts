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

/** Drawn size of lorryBoxSvg on the map, in px. */
export const LORRY_BOX_PX = { w: 68, h: 51 } as const;

/**
 * The lorry on the Last Mile fleet map (owner 2026-12-15: 3D, not cartoon): a white box lorry seen from the front quarter,
 * shaded with gradients and tinted glass, with a band in the lorry's colour along the box.
 * It never turns, so a small badge with an arrow shows the heading; dimmed with no badge when the engine is off.
 */
export function lorryBoxSvg(color: string, heading: number | null, state: LorryIconState): string {
  const off = state === 'off';
  const band = off ? LORRY_OFF_COLOR : color;
  const lamp = off ? '#aeb4bb' : '#fff3c4';
  const badge = off || heading == null
    ? ''
    : `<g transform="translate(85 12)"><circle r="8.6" fill="${band}" stroke="#fff" stroke-width="1.7"/><path d="M 0 -5.2 L 4 3.8 L 0 1.7 L -4 3.8 Z" fill="#fff" transform="rotate(${Math.round(heading)})"/></g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 72" width="96" height="72">
<defs>
<radialGradient id="sh" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#000" stop-opacity=".38"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
<linearGradient id="sd" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dfe4ea"/></linearGradient>
<linearGradient id="fr" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#d3d9e0"/><stop offset="1" stop-color="#b3bbc5"/></linearGradient>
<linearGradient id="cs" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fdfdfe"/><stop offset="1" stop-color="#d9dfe6"/></linearGradient>
<linearGradient id="cf" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#eef1f4"/><stop offset="1" stop-color="#c2cad3"/></linearGradient>
<linearGradient id="gl" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#3b5266"/><stop offset="1" stop-color="#141d26"/></linearGradient>
<linearGradient id="rm" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#e3e7ec"/><stop offset="1" stop-color="#8b949e"/></linearGradient>
</defs>
<ellipse cx="48" cy="63" rx="42" ry="6" fill="url(#sh)"/>
<g opacity="${off ? '.78' : '1'}">
<polygon points="10,53 60,52 80,51.5 89,49 89.2,52 80,55.5 60,56.5 10,57.5" fill="#1d2228"/>
<polygon points="8,22 58,17 66,13.5 18,18" fill="#f8fafb"/>
<polygon points="8,22 58,17 58,52 8,53" fill="url(#sd)"/>
<polygon points="58,17 66,13.5 66,47 58,52" fill="url(#fr)"/>
<polygon points="8,43.6 58,42.2 58,52 8,53" fill="${band}"/>
<polygon points="58,42.2 66,38 66,47 58,52" fill="${band}"/><polygon points="58,42.2 66,38 66,47 58,52" fill="#000" fill-opacity=".3"/>
<polygon points="8,43.6 58,42.2 58,43.4 8,44.8" fill="#fff" fill-opacity=".35"/>
<path d="M 24.7 20.4 V 43.1 M 41.3 18.7 V 42.7" stroke="#8a94a0" stroke-opacity=".45" stroke-width=".6" fill="none"/>
<path d="M 8 22 L 58 17 L 66 13.5" stroke="#ffffff" stroke-width=".9" fill="none"/>
<polygon points="59,27 72,26 78,35 79,52 59,53" fill="url(#cs)"/>
<polygon points="72,26 82,24.5 88,33.5 89,49 79,52 78,35" fill="url(#cf)"/>
<polygon points="61.5,29.6 71,28.9 75.4,35.6 61.5,36.6" fill="url(#gl)"/>
<polygon points="74.2,27.7 81.4,26.7 86.5,34 79.6,35.6" fill="url(#gl)"/>
<polygon points="75.6,28 77.6,27.7 82.4,35 80.6,35.4" fill="#fff" fill-opacity=".16"/>
<path d="M 61.5 38.4 L 77.4 37 V 50.6" stroke="#9aa3ad" stroke-opacity=".7" stroke-width=".6" fill="none"/>
<polygon points="79.6,40.2 88.5,38.1 88.8,42.8 79.7,45.2" fill="#262d35"/>
<polygon points="79.4,47 89,44.6 89.1,49 79.5,52" fill="#343c45"/>
<ellipse cx="81.6" cy="45.9" rx="1.5" ry="1.1" fill="${lamp}"/><ellipse cx="87.3" cy="44.3" rx="1.4" ry="1.1" fill="${lamp}"/>
<rect x="76.6" y="30.6" width="1.8" height="4.2" rx=".8" fill="#1d2228"/>
<g fill="none" stroke="#0f172a" stroke-opacity=".38" stroke-width=".7" stroke-linejoin="round">
<polygon points="8,22 18,18 66,13.5 66,47 58,52 8,53"/>
<polygon points="59,27 72,26 82,24.5 88,33.5 89,49 79,52 59,53"/>
</g>
<circle cx="22" cy="57" r="7.2" fill="#14171a"/><circle cx="22" cy="57" r="3.9" fill="url(#rm)"/><circle cx="22" cy="57" r="1.3" fill="#5c6670"/>
<circle cx="69" cy="57" r="7.2" fill="#14171a"/><circle cx="69" cy="57" r="3.9" fill="url(#rm)"/><circle cx="69" cy="57" r="1.3" fill="#5c6670"/>
</g>
${badge}</svg>`;
}

/** lorryBoxSvg as a marker icon URL. */
export function lorryBoxUrl(color: string, heading: number | null, state: LorryIconState): string {
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(lorryBoxSvg(color, heading, state))}`;
}
