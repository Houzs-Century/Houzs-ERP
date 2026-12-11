import { sxeDateOf, type PlanningOrder } from './delivery-planning-queries';
import { fmtDate } from '@2990s/shared';

/** Why a Pending Schedule row got the date it did (owner 2026-12-11, DP item 6). */
export type SuggestionKind = 'stock_not_ready' | 'on_expiry' | 'expiry_passed' | 'no_expiry' | 'joins_run' | 'day_full';

export type DeliverySuggestion = {
  date: string | null;
  kind: SuggestionKind;
  expiry: string | null;
  daysLate: number | null;
  region: string;
  regionLoad: number;
  regionCap: number | null;
  capDays: number;
  fullDay: string | null;
};

const HISTORY_DAYS = 30;
const MIN_HISTORY_DAYS = 5;
const RUN_WINDOW = 2;
const MAX_LOOKAHEAD = 30;

const day = (iso: string | null | undefined): string | null => (iso ? iso.slice(0, 10) : null);
const addDays = (iso: string, n: number): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** The rows the hint is for: Pending Schedule SO deliveries with no message status and no Delivery Date yet. */
export const needsSuggestion = (o: PlanningOrder): boolean =>
  o.delivery_state === 'PENDING_SCHEDULE' && o.row_type === 'so' && !o.delivery_message_status && !o.amended_delivery_date;

function regionCaps(rows: readonly PlanningOrder[], today: string): Map<string, { cap: number | null; days: number }> {
  const from = addDays(today, -HISTORY_DAYS);
  const perDay = new Map<string, Map<string, number>>();
  for (const o of rows) {
    const d = day(o.amended_delivery_date);
    if (o.row_type !== 'so' || !d || d < from || d >= today) continue;
    const m = perDay.get(o.region) ?? new Map<string, number>();
    m.set(d, (m.get(d) ?? 0) + 1);
    perDay.set(o.region, m);
  }
  const caps = new Map<string, { cap: number | null; days: number }>();
  for (const [region, m] of perDay) {
    const counts = [...m.values()].sort((a, b) => a - b);
    caps.set(region, { cap: counts.length < MIN_HISTORY_DAYS ? null : counts[Math.floor(counts.length * 0.75)], days: counts.length });
  }
  return caps;
}

/**
 * A suggested Delivery Date per row in scope, keyed by SO doc no. A hint only:
 * nothing here writes a date. Most overdue rows are placed first, and each
 * suggestion counts toward its region's load for the rows after it.
 */
export function suggestDeliveryDates(rows: readonly PlanningOrder[], today: string): Map<string, DeliverySuggestion> {
  const tomorrow = addDays(today, 1);
  const caps = regionCaps(rows, today);
  const load = new Map<string, number>();
  const key = (region: string, d: string) => `${region}|${d}`;
  for (const o of rows) {
    const d = day(o.amended_delivery_date);
    if (d && d >= tomorrow && o.delivery_state !== 'DELIVERED') load.set(key(o.region, d), (load.get(key(o.region, d)) ?? 0) + 1);
  }

  const queue = rows.filter(needsSuggestion)
    .map((o) => ({ o, expiry: day(sxeDateOf(o)) }))
    .sort((a, b) => (a.expiry ?? '9999').localeCompare(b.expiry ?? '9999') || a.o.so_doc_no.localeCompare(b.o.so_doc_no));

  const out = new Map<string, DeliverySuggestion>();
  for (const { o, expiry } of queue) {
    const { cap, days: capDays } = caps.get(o.region) ?? { cap: null, days: 0 };
    const base = { expiry, daysLate: expiry && expiry <= today ? daysBetween(expiry, today) : null, region: o.region, regionCap: cap, capDays, fullDay: null };
    if (!o.is_main_ready) {
      out.set(o.so_doc_no, { ...base, date: null, kind: 'stock_not_ready', regionLoad: 0 });
      continue;
    }
    const onExpiry = expiry != null && expiry >= tomorrow;
    const anchor = onExpiry ? expiry : tomorrow;
    const loadOn = (d: string) => load.get(key(o.region, d)) ?? 0;
    const fits = (d: string) => cap == null || loadOn(d) < cap;

    const window = Array.from({ length: RUN_WINDOW + 1 }, (_, i) => addDays(anchor, onExpiry ? -i : i)).filter((d) => d >= tomorrow);
    const run = window.find((d) => loadOn(d) > 0 && fits(d));
    let date = run ?? anchor;
    let kind: SuggestionKind = run ? 'joins_run' : onExpiry ? 'on_expiry' : expiry ? 'expiry_passed' : 'no_expiry';
    let fullDay: string | null = null;
    if (!run && !fits(anchor)) {
      fullDay = anchor;
      for (let i = 1; i <= MAX_LOOKAHEAD && !fits(date); i += 1) date = addDays(anchor, i);
      kind = 'day_full';
    }
    out.set(o.so_doc_no, { ...base, date, kind, regionLoad: loadOn(date), fullDay });
    load.set(key(o.region, date), loadOn(date) + 1);
  }
  return out;
}

/** The Reason column: why this date, in a few words. The modal shows the inputs in full. */
export function suggestionReason(s: DeliverySuggestion): string {
  const late = s.daysLate == null ? null : s.daysLate === 0 ? 'expiry is today' : `expiry passed ${s.daysLate}d ago`;
  switch (s.kind) {
    case 'stock_not_ready': return 'Stock not ready';
    case 'on_expiry': return 'On exemption expiry';
    case 'expiry_passed': return `${late ? late[0].toUpperCase() + late.slice(1) : 'Expiry passed'}: earliest day`;
    case 'no_expiry': return 'No expiry date: earliest day';
    case 'joins_run': return `Joins ${s.regionLoad} ${s.region} order${s.regionLoad === 1 ? '' : 's'} that day${late ? ` (${late})` : ''}`;
    case 'day_full': return `${s.region} full on ${fmtDate(s.fullDay)}: next free day`;
  }
}
