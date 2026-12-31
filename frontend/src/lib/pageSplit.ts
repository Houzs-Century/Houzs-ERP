export type WaitKind = "request" | "code";
/** One thing a page waited for. `to` is null while it still runs; `serverMs` is null when no answer said how long our server took. */
export type Wait = { kind: WaitKind; from: number; to: number | null; serverMs: number | null };
export type OpeningParts = { server_ms: number; network_ms: number; code_ms: number };

type Span = { part: keyof OpeningParts; from: number; to: number };
const FIRST_COUNTED: (keyof OpeningParts)[] = ["server_ms", "code_ms", "network_ms"];

function spansOf(wait: Wait, end: number): Span[] {
  const to = wait.to ?? end;
  if (wait.kind === "code") return [{ part: "code_ms", from: wait.from, to }];
  if (wait.serverMs === null) return [];
  const server = Math.min(Math.max(0, wait.serverMs), Math.max(0, to - wait.from));
  const reached = wait.from + (to - wait.from - server) / 2;
  return [
    { part: "network_ms", from: wait.from, to },
    { part: "server_ms", from: reached, to: reached + server },
  ];
}

/**
 * Where the time between `from` and `to` went. Waits overlap, so every moment is
 * counted once: our server first, then code, then the network. The road there and
 * back are taken as equally long. What is left over (drawing, a request that got
 * no answer) is in none of the three.
 */
export function splitOpening(waits: readonly Wait[], from: number, to: number): OpeningParts {
  const spans = waits
    .flatMap((wait) => spansOf(wait, to))
    .map((span) => ({ ...span, from: Math.max(from, span.from), to: Math.min(to, span.to) }))
    .filter((span) => span.to > span.from);
  const cuts = [...new Set(spans.flatMap((span) => [span.from, span.to]))].sort((a, b) => a - b);
  const parts: OpeningParts = { server_ms: 0, network_ms: 0, code_ms: 0 };
  cuts.slice(1).forEach((cut, i) => {
    const running = spans.filter((span) => span.from <= cuts[i] && span.to >= cut);
    const part = FIRST_COUNTED.find((name) => running.some((span) => span.part === name));
    if (part) parts[part] += cut - cuts[i];
  });
  return {
    server_ms: Math.floor(parts.server_ms),
    network_ms: Math.floor(parts.network_ms),
    code_ms: Math.floor(parts.code_ms),
  };
}

/** How long our side worked on an answer: `edge` holds the whole time behind the API address, `app` is the backend's own count. */
export function serverTimeOf(timing: string | null): number | null {
  const found = /(?:^|,)\s*edge;dur=([\d.]+)/.exec(timing ?? "") ?? /(?:^|,)\s*app;dur=([\d.]+)/.exec(timing ?? "");
  const ms = Number(found?.[1] ?? NaN);
  return Number.isFinite(ms) ? ms : null;
}

type LoadEntry = { name: string; startTime: number; requestStart: number; responseEnd: number };

/** The page itself and the program files a first screen loaded before the meter ran. The browser kept their times. */
export function bootWaits(page: LoadEntry | undefined, files: readonly LoadEntry[], ownOrigin: string): Wait[] {
  const code = (from: number, to: number): Wait => ({ kind: "code", from, to, serverMs: null });
  const waits = files
    .filter((file) => file.responseEnd > 0 && file.name.startsWith(`${ownOrigin}/`) && /\.(js|css)$/.test(file.name))
    .map((file) => code(file.startTime, file.responseEnd));
  if (!page || !(page.responseEnd > 0)) return waits;
  const connected = Math.max(page.startTime, page.requestStart);
  return [{ kind: "request", from: page.startTime, to: connected, serverMs: 0 }, code(connected, page.responseEnd), ...waits];
}
