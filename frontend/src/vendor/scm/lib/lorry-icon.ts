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
export const LORRY_BOX_PX = { w: 80, h: 56 } as const;

/** What a lorry is doing, for the Last Mile icon: driving, standing with the engine on, or engine off. */
export type LorryMotion = 'moving' | 'idle' | 'off';

/** Slower than this with the engine on counts as standing, in km/h. */
export const LORRY_IDLE_KMH = 3;

/** Engine off when the tracker says so; standing when it reports a speed under LORRY_IDLE_KMH; else driving. PURE. */
export function lorryMotionOf(v: { ignition?: boolean | null; speedKmh?: number | null }): LorryMotion {
  if (v.ignition === false) return 'off';
  return v.speedKmh != null && v.speedKmh < LORRY_IDLE_KMH ? 'idle' : 'moving';
}

/** Which of the four drawn angles shows a lorry driving on this heading (north is up); south-east when unknown. */
export type LorryBoxView = 'ne' | 'se' | 'sw' | 'nw';
export function lorryBoxView(heading: number | null): LorryBoxView {
  if (heading == null) return 'se';
  const h = ((heading % 360) + 360) % 360;
  if (h < 90) return 'ne';
  if (h < 180) return 'se';
  if (h < 270) return 'sw';
  return 'nw';
}

/** The angle to draw now: it keeps the angle already shown until the heading is slackDeg past its quarter, so a lorry
 *  driving along a quarter's edge does not flip back and forth. PURE. */
export function lorryBoxViewSticky(heading: number | null, shown: LorryBoxView | null, slackDeg: number): LorryBoxView {
  const next = lorryBoxView(heading);
  if (shown == null || heading == null || next === shown) return next;
  const centre = { ne: 45, se: 135, sw: 225, nw: 315 }[shown];
  const off = Math.abs(((((heading - centre) % 360) + 540) % 360) - 180);
  return off <= 45 + slackDeg ? shown : next;
}

/**
 * The lorry on the Last Mile fleet map (owner 2026-12-15: 3D, dark metal, not cartoon; "选 B 四个角度"): a cab-over box lorry,
 * graphite cab and the box in the lorry's colour, drawn from the front quarter when it drives south and from the rear quarter
 * when it drives north, mirrored for west. A badge with an arrow gives the exact heading; standing with the engine on it shows a pause badge and no glow;
 * no glow, lights or badge when off. A red mark in the other corner says a stop of its run is late.
 */
export function lorryBoxSvg(color: string, heading: number | null, state: LorryMotion, view: LorryBoxView, late: boolean): string {
  const off = state === 'off';
  const idle = state === 'idle';
  const line = off ? LORRY_OFF_COLOR : color;
  const rear = view === 'ne' || view === 'nw';
  const mirror = view === 'sw' || view === 'nw';
  const lamp = off ? '#59626c' : '#fff6d6';
  const tail = off ? '#6b3f3c' : '#ff5a4d';
  const glow = off || idle ? '' : `<ellipse cx="58" cy="69" rx="54" ry="10" fill="url(#ug)"/>`;
  const beams = off ? '' : '<circle cx="99.4" cy="50.6" r="3.4" fill="#fff6d6" fill-opacity=".28"/><circle cx="107" cy="48.6" r="3.2" fill="#fff6d6" fill-opacity=".28"/>';
  const badgeX = mirror ? 14 : 106;
  const alert = late
    ? `<g transform="translate(${mirror ? 106 : 14} 13)"><circle r="7.6" fill="#dc2626" stroke="#fff" stroke-width="1.6"/><path d="M 0 -4.2 V 0.8 M 0 3.7 V 3.9" stroke="#fff" stroke-width="2.1" stroke-linecap="round" fill="none"/></g>`
    : '';
  const badge = off
    ? ''
    : idle
    ? `<g transform="translate(${badgeX} 13)"><circle r="8.4" fill="#10161b" stroke="#f59e0b" stroke-width="2"/><path d="M -2.4 -3.6 V 3.6 M 2.4 -3.6 V 3.6" stroke="#f59e0b" stroke-width="2.2" stroke-linecap="round" fill="none"/></g>`
    : heading == null
    ? ''
    : `<g transform="translate(${badgeX} 13)"><circle r="8.4" fill="#10161b" stroke="${line}" stroke-width="2"/><path d="M 0 -5 L 3.9 3.6 L 0 1.6 L -3.9 3.6 Z" fill="${line}" transform="rotate(${Math.round(heading)})"/></g>`;
  const wheel = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="8.4" fill="#090b0d"/><circle cx="${x}" cy="${y}" r="4.6" fill="url(#rm)"/><circle cx="${x}" cy="${y}" r="1.6" fill="#3d454e"/>`;
  const front = `<polygon points="10,57.5 74,56 96.5,57.5 109.5,54 109.7,57.4 97,61.4 74,60.6 10,62.2" fill="#0c0e11"/>
<polygon points="8,24 74,18 84,14.5 20,19.6" fill="${line}"/><polygon points="8,24 74,18 84,14.5 20,19.6" fill="#fff" fill-opacity=".42"/>
<polygon points="8,24 74,18 74,56 8,58" fill="${line}"/><polygon points="8,24 74,18 74,56 8,58" fill="url(#sd)"/>
<polygon points="74,18 84,14.5 84,50 74,56" fill="${line}"/><polygon points="74,18 84,14.5 84,50 74,56" fill="#000" fill-opacity=".5"/>
<path d="M 30 22 V 57.3 M 52 20 V 56.6" stroke="#000" stroke-opacity=".35" stroke-width=".7" fill="none"/>
<path d="M 30.8 22 V 57.3 M 52.8 20 V 56.6" stroke="#fff" stroke-opacity=".1" stroke-width=".5" fill="none"/>
<polygon points="8,45.3 74,42.6 74,44.1 8,47" fill="#fff" fill-opacity=".55"/>
<path d="M 8 24 L 74 18 L 84 14.5" stroke="#c3ccd6" stroke-opacity=".8" stroke-width=".9" fill="none"/>
<path d="M 74 18 V 56" stroke="#8792a0" stroke-opacity=".45" stroke-width=".6" fill="none"/>
<polygon points="75,31.6 89,30.5 101,28.5 87.6,29.4" fill="#7a8591"/>
<polygon points="75,31.6 89,30.5 95.5,40 96.5,57.5 75,59" fill="url(#cs)"/>
<polygon points="89,30.5 101,28.5 108,38 109.5,54 96.5,57.5 95.5,40" fill="url(#cf)"/>
<polygon points="77.4,34 87.8,33.2 92.8,40.6 77.4,41.8" fill="url(#gl)"/>
<polygon points="91.2,32.2 100,30.8 106.2,38.6 97.4,40.4" fill="url(#gl)"/>
<polygon points="93,32.4 95.4,32 101.4,39.6 99.2,40" fill="#fff" fill-opacity=".22"/>
<path d="M 77.4 44 L 94.6 42.6 V 55.8" stroke="#000" stroke-opacity=".4" stroke-width=".7" fill="none"/>
<path d="M 75 48.4 L 96 46.6" stroke="${line}" stroke-width="1.6" fill="none"/>
<path d="M 96 46.6 L 109 43.4" stroke="${line}" stroke-opacity=".6" stroke-width="1.4" fill="none"/>
<polygon points="97,48.4 109.1,45.3 109.3,49.6 97.1,53" fill="#07090b"/>
<path d="M 97.6 50.6 L 108.8 47.6" stroke="#9aa5b1" stroke-opacity=".7" stroke-width=".6" fill="none"/>
${beams}<ellipse cx="99.4" cy="50.6" rx="1.7" ry="1.2" fill="${lamp}"/><ellipse cx="107" cy="48.6" rx="1.6" ry="1.2" fill="${lamp}"/>
<rect x="93.6" y="35" width="2" height="4.8" rx=".9" fill="#0c0e11"/>
<path d="M 75 31.6 L 89 30.5 L 101 28.5 L 108 38" stroke="#c3ccd6" stroke-opacity=".7" stroke-width=".8" fill="none"/>
<polygon points="8,24 20,19.6 84,14.5 84,29.4 101,28.5 108,38 109.5,54 96.5,57.5 75,59 74,56 8,58" fill="none" stroke="#aeb8c3" stroke-opacity=".45" stroke-width=".7" stroke-linejoin="round"/>
${wheel(26, 61)}${wheel(86, 61.6)}`;
  const back = `<polygon points="20,57.5 84,56 106.5,57.5 106.7,61 84,60.6 20,62.2" fill="#0c0e11"/>
<polygon points="18,58 8,54.5 8,57.4 18,61.6" fill="#07090b"/>
<polygon points="85,31.6 99,30.5 91,27.6 77,28.7" fill="#7a8591"/>
<polygon points="85,31.6 99,30.5 105.5,40 106.5,57.5 85,59" fill="url(#cs)"/>
<polygon points="87.4,34 97.8,33.2 102.8,40.6 87.4,41.8" fill="url(#gl)"/>
<path d="M 87.4 44 L 104.6 42.6 V 56" stroke="#000" stroke-opacity=".4" stroke-width=".7" fill="none"/>
<path d="M 85 48.4 L 106.2 46.6" stroke="${line}" stroke-width="1.6" fill="none"/>
<rect x="103.8" y="35" width="2" height="4.8" rx=".9" fill="#0c0e11"/>
<path d="M 85 31.6 L 99 30.5 L 105.5 40" stroke="#c3ccd6" stroke-opacity=".7" stroke-width=".8" fill="none"/>
<polygon points="18,24 84,18 74,14.5 8,20.5" fill="${line}"/><polygon points="18,24 84,18 74,14.5 8,20.5" fill="#fff" fill-opacity=".42"/>
<polygon points="18,24 84,18 84,56 18,58" fill="${line}"/><polygon points="18,24 84,18 84,56 18,58" fill="url(#sd)"/>
<polygon points="18,24 8,20.5 8,54.5 18,58" fill="${line}"/><polygon points="18,24 8,20.5 8,54.5 18,58" fill="#000" fill-opacity=".5"/>
<path d="M 40 22 V 57.3 M 62 20 V 56.6" stroke="#000" stroke-opacity=".35" stroke-width=".7" fill="none"/>
<path d="M 40.8 22 V 57.3 M 62.8 20 V 56.6" stroke="#fff" stroke-opacity=".1" stroke-width=".5" fill="none"/>
<polygon points="18,45.3 84,42.6 84,44.1 18,47" fill="#fff" fill-opacity=".55"/>
<polygon points="16.6,25.8 9.4,23.2 9.4,52.6 16.6,55.2" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width=".6"/>
<path d="M 13 24.5 V 53.9" stroke="#000" stroke-opacity=".5" stroke-width=".7" fill="none"/>
<path d="M 11.4 30 V 49 M 14.6 31.2 V 50.2" stroke="#c3ccd6" stroke-opacity=".6" stroke-width=".6" fill="none"/>
<ellipse cx="9.8" cy="53.4" rx="1.1" ry="1.5" fill="${tail}"/><ellipse cx="16.3" cy="55.7" rx="1.1" ry="1.5" fill="${tail}"/>
<path d="M 8 20.5 L 18 24 L 84 18" stroke="#c3ccd6" stroke-opacity=".8" stroke-width=".9" fill="none"/>
<path d="M 18 24 V 58" stroke="#8792a0" stroke-opacity=".45" stroke-width=".6" fill="none"/>
<polygon points="8,20.5 74,14.5 84,18 84,31.6 99,30.5 105.5,40 106.5,57.5 85,59 84,56 18,58 8,54.5" fill="none" stroke="#aeb8c3" stroke-opacity=".45" stroke-width=".7" stroke-linejoin="round"/>
${wheel(36, 61)}${wheel(96, 61.6)}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 84" width="120" height="84">
<defs>
<radialGradient id="ug" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="${line}" stop-opacity=".55"/><stop offset="1" stop-color="${line}" stop-opacity="0"/></radialGradient>
<radialGradient id="sh" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#000" stop-opacity=".5"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
<linearGradient id="sd" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".3"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".42"/></linearGradient>
<linearGradient id="cs" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#56606b"/><stop offset="1" stop-color="#1e2329"/></linearGradient>
<linearGradient id="cf" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#434c56"/><stop offset="1" stop-color="#14181c"/></linearGradient>
<linearGradient id="gl" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#9cc3df"/><stop offset=".55" stop-color="#35526a"/><stop offset="1" stop-color="#101922"/></linearGradient>
<linearGradient id="rm" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#f3f5f7"/><stop offset="1" stop-color="#6f7984"/></linearGradient>
</defs>
${glow}<ellipse cx="58" cy="68" rx="48" ry="6" fill="url(#sh)"/>
<g opacity="${off ? '.82' : '1'}"${mirror ? ' transform="translate(116 0) scale(-1 1)"' : ''}>
${rear ? back : front}
</g>
${badge}${alert}</svg>`;
}

/** lorryBoxSvg as a marker icon URL. */
export function lorryBoxUrl(color: string, heading: number | null, state: LorryMotion, view: LorryBoxView, late: boolean): string {
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(lorryBoxSvg(color, heading, state, view, late))}`;
}
