import { rowRefOf, sxeDateOf, type PlanningOrder } from './delivery-planning-queries';

/** Why a Pending Schedule row got the date it did (owner 2026-12-11, DP item 6). */
export type SuggestionKind = 'stock_not_ready' | 'on_expiry' | 'expiry_passed' | 'no_expiry' | 'joins_run';

export type DeliverySuggestion = {
  date: string | null;
  kind: SuggestionKind;
  expiry: string | null;
  daysLate: number | null;
  region: string;
  regionLoad: number;
};

const RUN_WINDOW = 2;

const day = (iso: string | null | undefined): string | null => (iso ? iso.slice(0, 10) : null);
const addDays = (iso: string, n: number): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** The rows the hint is for: Pending Schedule SO deliveries with no message status and no Delivery Date yet. */
export const needsSuggestion = (o: PlanningOrder): boolean =>
  o.delivery_state === 'PENDING_SCHEDULE' && o.row_type === 'so' && !o.delivery_message_status && !o.amended_delivery_date;

/**
 * A suggested Delivery Date per row in scope, keyed by row (rowRefOf). A hint only:
 * nothing here writes a date. Most overdue rows are placed first, and each
 * suggestion counts toward its region's jobs for the rows after it.
 */
export function suggestDeliveryDates(rows: readonly PlanningOrder[], today: string): Map<string, DeliverySuggestion> {
  const tomorrow = addDays(today, 1);
  const load = new Map<string, number>();
  const key = (region: string, d: string) => `${region}|${d}`;
  for (const o of rows) {
    const d = day(o.amended_delivery_date);
    if (d && d >= tomorrow && o.delivery_state !== 'DELIVERED') load.set(key(o.region, d), (load.get(key(o.region, d)) ?? 0) + 1);
  }

  const queue = rows.filter(needsSuggestion)
    .map((o) => ({ o, expiry: day(sxeDateOf(o)) }))
    .sort((a, b) => (a.expiry ?? '9999').localeCompare(b.expiry ?? '9999') || rowRefOf(a.o).localeCompare(rowRefOf(b.o)));

  const out = new Map<string, DeliverySuggestion>();
  for (const { o, expiry } of queue) {
    const base = { expiry, daysLate: expiry && expiry <= today ? daysBetween(expiry, today) : null, region: o.region };
    if (!o.is_main_ready) {
      out.set(rowRefOf(o), { ...base, date: null, kind: 'stock_not_ready', regionLoad: 0 });
      continue;
    }
    const onExpiry = expiry != null && expiry >= tomorrow;
    const anchor = onExpiry ? expiry : tomorrow;
    const loadOn = (d: string) => load.get(key(o.region, d)) ?? 0;
    const window = Array.from({ length: RUN_WINDOW + 1 }, (_, i) => addDays(anchor, onExpiry ? -i : i)).filter((d) => d >= tomorrow);
    const run = window.find((d) => loadOn(d) > 0);
    const date = run ?? anchor;
    const kind: SuggestionKind = run ? 'joins_run' : onExpiry ? 'on_expiry' : expiry ? 'expiry_passed' : 'no_expiry';
    out.set(rowRefOf(o), { ...base, date, kind, regionLoad: loadOn(date) });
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
    case 'joins_run': return `Joins ${s.regionLoad} ${s.region} job${s.regionLoad === 1 ? '' : 's'} that day${late ? ` (${late})` : ''}`;
  }
}
