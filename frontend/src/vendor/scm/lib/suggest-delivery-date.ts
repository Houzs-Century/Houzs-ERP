import { fmtDate } from '@2990s/shared';
import { addDays } from '../../../lib/dateRangePresets';
import { rowRefOf, soRowTarget, sxeDateOf, type PlanningOrder, type SoRowTarget } from './delivery-planning-queries';
import { openDayRoom, type DayCheck, type DayRoomAsk, type DayRoomResponse, type DayRoomView, type Load } from './delivery-day-room';

/** Why a Pending Schedule row got the date it did (owner 2026-12-11, DP item 6). */
export type SuggestionKind = 'stock_not_ready' | 'on_expiry' | 'expiry_passed' | 'no_expiry' | 'joins_run' | 'moved' | 'no_room';

type Refusal = Extract<DayCheck, { ok: false }>['why'];

/** `aimFrom` = the date the rule aimed at came from the exemption expiry, an earlier Deliver Before, or neither.
 *  `blocked` = the aim day, when it could not be used. `passedOver` = the other days tried before the date found. */
export type DeliverySuggestion = {
  date: string | null;
  kind: SuggestionKind;
  expiry: string | null;
  deliverBy: string | null;
  aimFrom: 'expiry' | 'deliver_by' | null;
  daysLate: number | null;
  region: string;
  regionLoad: number;
  sets: number | null;
  blocked: { date: string; why: Refusal; view: DayRoomView | null } | null;
  passedOver: number;
  room: DayRoomView | null;
  roomChecked: 'yes' | 'transporter' | 'no';
};

const RUN_WINDOW = 2;
const EARLIER_DAYS = 7;
const LATER_DAYS = 30;
const MAX_AHEAD = 210;

const day = (iso: string | null | undefined): string | null => (iso ? iso.slice(0, 10) : null);
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const span = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** The rows the hint is for: Pending Schedule SO deliveries with no message status and no Delivery Date yet. */
export const needsSuggestion = (o: PlanningOrder): boolean =>
  o.delivery_state === 'PENDING_SCHEDULE' && o.row_type === 'so' && !o.delivery_message_status && !o.amended_delivery_date;

function customerExpects(o: PlanningOrder) {
  const expiry = day(sxeDateOf(o));
  const deliverBy = day(o.customer_deliver_by_date);
  const sooner = deliverBy != null && (expiry == null || deliverBy < expiry);
  const aim = sooner ? deliverBy : expiry;
  return { expiry, deliverBy, aim, aimFrom: aim == null ? null : sooner ? 'deliver_by' as const : 'expiry' as const };
}

const isBooked = (o: PlanningOrder, tomorrow: string): boolean => {
  const d = day(o.amended_delivery_date);
  return d != null && d >= tomorrow && o.delivery_state !== 'DELIVERED';
};

/** What to ask the day-room read for: the orders to date, the orders already dated from tomorrow, and
 *  the days in play. Null when no row needs a date, so nothing is fetched. */
export function dayRoomAskFor(rows: readonly PlanningOrder[], today: string): DayRoomAsk | null {
  const tomorrow = addDays(today, 1);
  const waiting = rows.filter((o) => needsSuggestion(o) && o.is_main_ready);
  if (waiting.length === 0) return null;
  const last = waiting.reduce((m, o) => { const a = customerExpects(o).aim; return a && a > m ? a : m; }, tomorrow);
  const to = addDays(last, LATER_DAYS);
  const cap = addDays(tomorrow, MAX_AHEAD);
  return {
    soDocNos: [...waiting, ...rows.filter((o) => o.row_type === 'so' && isBooked(o, tomorrow))].map((o) => o.so_doc_no),
    from: tomorrow,
    to: to < cap ? to : cap,
  };
}

/**
 * A suggested Delivery Date per row in scope, keyed by row (rowRefOf). A hint only:
 * nothing here writes a date. Most overdue rows are placed first, and each
 * suggestion counts toward its region's jobs and its day's lorry room for the rows after it.
 * `roomFacts` null = lorry room, locked days and leave are not known: the date ignores them and says so.
 */
export function suggestDeliveryDates(rows: readonly PlanningOrder[], today: string, roomFacts: DayRoomResponse | null): Map<string, DeliverySuggestion> {
  const tomorrow = addDays(today, 1);
  const room = roomFacts ? openDayRoom(roomFacts) : null;
  const jobs = new Map<string, number>();
  const key = (region: string, d: string) => `${region}|${d}`;
  const loadOf = (o: PlanningOrder): Load => ({ sets: room?.setsOf(o.so_doc_no) ?? 0, revenueSen: o.local_total_sen });
  const counted = new Set<string>();
  const inTally = (o: PlanningOrder, d: string) => counted.has(`${o.so_doc_no}|${d}`);
  const book = (o: PlanningOrder, d: string) => {
    jobs.set(key(o.region, d), (jobs.get(key(o.region, d)) ?? 0) + 1);
    if (o.row_type !== 'so' || inTally(o, d)) return;
    counted.add(`${o.so_doc_no}|${d}`);
    room?.add(o.warehouse_id, d, loadOf(o));
  };
  for (const o of rows) if (isBooked(o, tomorrow)) book(o, day(o.amended_delivery_date)!);

  const queue = rows.filter(needsSuggestion)
    .map((o) => ({ o, ...customerExpects(o) }))
    .sort((a, b) => (a.aim ?? '9999').localeCompare(b.aim ?? '9999') || rowRefOf(a.o).localeCompare(rowRefOf(b.o)));

  const out = new Map<string, DeliverySuggestion>();
  for (const { o, expiry, deliverBy, aim, aimFrom } of queue) {
    const base = {
      expiry, deliverBy, aimFrom, region: o.region, daysLate: aim && aim <= today ? daysBetween(aim, today) : null,
      sets: room ? room.setsOf(o.so_doc_no) : null, blocked: null, passedOver: 0, room: null, roomChecked: 'no' as const,
    };
    if (!o.is_main_ready) {
      out.set(rowRefOf(o), { ...base, date: null, kind: 'stock_not_ready', regionLoad: 0 });
      continue;
    }
    const onAim = aim != null && aim >= tomorrow;
    const anchor = onAim ? aim : tomorrow;
    const jobsOn = (d: string) => jobs.get(key(o.region, d)) ?? 0;
    const needOn = (d: string): Load => (inTally(o, d) ? { sets: 0, revenueSen: 0 } : loadOf(o));
    const check = (d: string): DayCheck => (room && d <= room.to ? room.check(o.warehouse_id, d, needOn(d)) : { ok: true, view: null });
    const usable = (d: string) => check(d).ok;
    const daysFrom = (steps: number[]) => steps.map((i) => addDays(anchor, i)).filter((d) => d >= tomorrow);

    const near = daysFrom(span(0, RUN_WINDOW).map((i) => (onAim ? -i : i)));
    const run = near.find((d) => jobsOn(d) > 0 && usable(d));
    const spread = daysFrom([...(onAim ? span(0, EARLIER_DAYS).map((i) => -i) : []), ...span(onAim ? 1 : 0, LATER_DAYS)]);
    const date = run ?? spread.find(usable) ?? null;

    const atAnchor = check(anchor);
    const blocked = atAnchor.ok ? null : { date: anchor, why: atAnchor.why, view: atAnchor.view };
    const chosen = date ? check(date) : null;
    const kind: SuggestionKind = date == null ? 'no_room' : run ? 'joins_run' : date !== anchor ? 'moved' : onAim ? 'on_expiry' : aim ? 'expiry_passed' : 'no_expiry';
    out.set(rowRefOf(o), {
      ...base, date, kind, blocked, passedOver: date && !run ? Math.max(0, spread.indexOf(date) - 1) : 0, regionLoad: date ? jobsOn(date) : 0, room: chosen?.view ?? null,
      roomChecked: room == null || (date != null && date > room.to) ? 'no' : chosen != null && chosen.view == null ? 'transporter' : 'yes',
    });
    if (date) book(o, date);
  }
  return out;
}

const REFUSED: Record<Refusal, string> = {
  locked: 'is locked',
  no_lorry: 'has no lorry free',
  full_sets: 'has no lorry room',
  full_value: 'is at the lorry value limit',
};

/** Why a day could not be used, as "30/12/2026 is locked". */
export const blockedText = (b: NonNullable<DeliverySuggestion['blocked']>): string => `${fmtDate(b.date)} ${REFUSED[b.why]}`;

/** The Reason column: why this date, in a few words. The modal shows the inputs in full. */
export function suggestionReason(s: DeliverySuggestion): string {
  const what = s.aimFrom === 'deliver_by' ? 'Deliver Before' : 'expiry';
  const late = s.daysLate == null ? null : s.daysLate === 0 ? `${what} is today` : `${what} passed ${s.daysLate}d ago`;
  switch (s.kind) {
    case 'stock_not_ready': return 'Stock not ready';
    case 'on_expiry': return s.aimFrom === 'deliver_by' ? 'On the Deliver Before date' : 'On exemption expiry';
    case 'expiry_passed': return `${late ? late[0]!.toUpperCase() + late.slice(1) : 'Expiry passed'}: earliest day`;
    case 'no_expiry': return 'No expiry date: earliest day';
    case 'joins_run': return `Joins ${s.regionLoad} ${s.region} job${s.regionLoad === 1 ? '' : 's'} that day${late ? ` (${late})` : ''}`;
    case 'moved': return `${s.blocked ? blockedText(s.blocked) : 'Aim day not free'}: nearest free day${late ? ` (${late})` : ''}`;
    case 'no_room': return `${s.blocked ? blockedText(s.blocked) : 'Aim day not free'}, and no free day in the next ${LATER_DAYS} days`;
  }
}

export type AcceptPlan = { saves: Array<{ docNo: string; date: string; target: SoRowTarget }>; noDate: number };

/** What accepting the suggested dates of the ticked rows saves; ticked rows with no suggested date are counted, not saved. */
export function planAcceptDates(ticked: readonly PlanningOrder[], byRow: ReadonlyMap<string, DeliverySuggestion>): AcceptPlan {
  const saves = ticked.flatMap((o) => {
    const date = o.row_type === 'so' ? byRow.get(rowRefOf(o))?.date : null;
    return date ? [{ docNo: o.so_doc_no, date, target: soRowTarget(o) }] : [];
  });
  return { saves, noDate: ticked.length - saves.length };
}
