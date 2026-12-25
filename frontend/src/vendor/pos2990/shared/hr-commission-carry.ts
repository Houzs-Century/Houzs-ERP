// Later changes to a LOCKED period's orders, carried into the next open period.
//
// Owner 2026-12-09: 「需要确保有一个 cut-off 和锁的功能：当我确定完并锁定后，他们
// 后续的改动只能 catch 在下个月」, and his pick A the same day: a change made after
// the lock counts as sales of the next open period. It adds to (or takes from)
// that period's goods, its group sales and its KPI counts, at that period's
// rates. The cut-off is the moment the period is locked.
//
// HOW. A lock stores, per order, what the order put into the payout: its
// BASELINE. The next open period lists every locked order as it stands today,
// compares it with its baseline and pays the difference. An order keyed late into
// a locked range has no baseline, so all of it is carried; a cancelled one
// carries minus its baseline; one moved to another salesperson leaves the first
// and joins the second. Locking that next period records the carried orders at
// their new figures (a cancelled one at zero), so each change is paid once.
//
// Pure: no I/O, no clock. commission-engine.ts loads the inputs.

/** What one order put into a locked payout. Money in centi. */
export interface OrderBaseline {
  docNo: string;
  /** The salesperson the order paid. */
  staffId: string;
  /** The order's goods (its four goods buckets), before the item-KPI exclusion. */
  goodsCenti: number;
  /** The item-KPI exclusion taken off those goods. */
  excludedCenti: number;
  /** What the order counted, per rule key (kpiFlagKey): 1 under each rule that
   *  fired on it. */
  kpiUnits: Record<string, number>;
}

/** A locked period and the baselines its lock recorded. */
export interface LockedPeriod {
  /** YYYY-MM-DD, inclusive. */
  from: string;
  to: string;
  orders: OrderBaseline[];
}

/** added = not in the locked payout (keyed late, earning again, or moved in);
 *  removed = in it but no longer earning there (cancelled, held, moved out);
 *  changed = still there, with different figures. */
export type CarryKind = 'added' | 'removed' | 'changed';

/** One order's difference between its baseline and today, signed: what the next
 *  open period adds for `staffId`. */
export interface CarriedChange {
  docNo: string;
  staffId: string;
  kind: CarryKind;
  goodsCenti: number;
  excludedCenti: number;
  kpiUnits: Record<string, number>;
}

/** Everything carried for one salesperson. */
export interface CarriedTotals {
  goodsCenti: number;
  excludedCenti: number;
  kpiUnits: Record<string, number>;
  changes: CarriedChange[];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The day after `isoDate` (YYYY-MM-DD), as YYYY-MM-DD. */
const dayAfter = (isoDate: string): string => {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

// ── the payout period ───────────────────────────────────────────────────────

/** 2990 pays commission on the 16th to the 15th (owner 2026-12-09). */
export const PAYOUT_PERIOD_START_DAY = 16;

/** The payout period (16th to 15th) that `isoDate` falls in. */
export const payoutPeriodContaining = (isoDate: string): { from: string; to: string } => {
  const y = Number(isoDate.slice(0, 4));
  const m = Number(isoDate.slice(5, 7)) - 1;
  const day = Number(isoDate.slice(8, 10));
  const startMonth = day >= PAYOUT_PERIOD_START_DAY ? m : m - 1;
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return {
    from: iso(new Date(Date.UTC(y, startMonth, PAYOUT_PERIOD_START_DAY))),
    to: iso(new Date(Date.UTC(y, startMonth + 1, PAYOUT_PERIOD_START_DAY - 1))),
  };
};

// ── lock order ──────────────────────────────────────────────────────────────
// Each lock's baselines are what the next one compares against, so periods are
// locked one after another with no gap or overlap, and only the latest can be
// unlocked. Checked by the API, shown by the screen, decided here once.

/** Why `from`..`to` cannot be locked now, or null when it can. `locked` = the
 *  periods locked today. */
export const lockRangeError = (
  locked: ReadonlyArray<Pick<LockedPeriod, 'from' | 'to'>>,
  from: string,
  to: string,
): string | null => {
  if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) return 'the dates must be YYYY-MM-DD';
  if (to < from) return 'the To date is before the From date';
  const next = carryLandsOn(locked);
  if (next !== null && from !== next) {
    return `periods are locked in order: the next one starts on ${next}`;
  }
  return null;
};

/** Why `from`..`to` cannot be unlocked now, or null when it can. */
export const unlockRangeError = (
  locked: ReadonlyArray<Pick<LockedPeriod, 'from' | 'to'>>,
  from: string,
  to: string,
): string | null => {
  if (!locked.some((p) => p.from === from && p.to === to)) return 'this period is not locked';
  const latest = [...locked].sort((a, b) => b.to.localeCompare(a.to))[0];
  if (latest && latest.to !== to) {
    return `only the latest locked period can be unlocked: unlock ${latest.from} to ${latest.to} first`;
  }
  return null;
};

/**
 * The first day of the period that receives the carried changes: the day after
 * the latest locked period ends. Null while nothing is locked.
 *
 * Only that period carries. Any other range (a later one, or one picked by hand)
 * carries nothing, so a change is never paid in two open periods at once.
 */
export const carryLandsOn = (periods: ReadonlyArray<Pick<LockedPeriod, 'to'>>): string | null => {
  let latest: string | null = null;
  for (const p of periods) {
    if (!ISO_DATE.test(p.to)) continue;
    if (latest === null || p.to > latest) latest = p.to;
  }
  return latest === null ? null : dayAfter(latest);
};

/** Each order's baseline: the one recorded by the latest locked period that
 *  recorded the order. A period that carried a change records the order again
 *  at its new figures, which is how a change is not carried twice. */
export const baselinesOf = (periods: ReadonlyArray<LockedPeriod>): Map<string, OrderBaseline> => {
  const out = new Map<string, OrderBaseline>();
  for (const p of [...periods].sort((a, b) => a.to.localeCompare(b.to))) {
    for (const o of p.orders) out.set(o.docNo, o);
  }
  return out;
};

const unitsDiff = (now: Record<string, number>, was: Record<string, number>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const key of new Set([...Object.keys(now), ...Object.keys(was)])) {
    const d = (now[key] ?? 0) - (was[key] ?? 0);
    if (d !== 0) out[key] = d;
  }
  return out;
};

const negated = (units: Record<string, number>): Record<string, number> =>
  unitsDiff({}, units);

const isNothing = (c: Pick<CarriedChange, 'goodsCenti' | 'excludedCenti' | 'kpiUnits'>): boolean =>
  c.goodsCenti === 0 && c.excludedCenti === 0 && Object.keys(c.kpiUnits).length === 0;

/**
 * What changed since the lock, order by order.
 *
 * `locked` = each order's baseline (baselinesOf). `today` = every order of the
 * locked ranges that earns commission today, figured the same way. An order in
 * neither earns nothing in both and is not listed; one whose figures did not
 * move is not listed either.
 */
export const carriedChanges = (
  locked: ReadonlyMap<string, OrderBaseline>,
  today: ReadonlyMap<string, OrderBaseline>,
): CarriedChange[] => {
  const out: CarriedChange[] = [];
  const push = (c: CarriedChange) => { if (!isNothing(c)) out.push(c); };
  for (const docNo of [...new Set([...locked.keys(), ...today.keys()])].sort()) {
    const was = locked.get(docNo) ?? null;
    const now = today.get(docNo) ?? null;
    if (was && now && was.staffId === now.staffId) {
      push({
        docNo, staffId: now.staffId, kind: 'changed',
        goodsCenti: now.goodsCenti - was.goodsCenti,
        excludedCenti: now.excludedCenti - was.excludedCenti,
        kpiUnits: unitsDiff(now.kpiUnits, was.kpiUnits),
      });
      continue;
    }
    if (was) {
      push({
        // 0 - x, not -x: a stored figure of 0 must carry as 0, never -0.
        docNo, staffId: was.staffId, kind: 'removed',
        goodsCenti: 0 - was.goodsCenti, excludedCenti: 0 - was.excludedCenti, kpiUnits: negated(was.kpiUnits),
      });
    }
    if (now) {
      push({
        docNo, staffId: now.staffId, kind: 'added',
        goodsCenti: now.goodsCenti, excludedCenti: now.excludedCenti, kpiUnits: unitsDiff(now.kpiUnits, {}),
      });
    }
  }
  return out;
};

/** The carried changes summed per salesperson. */
export const carriedByStaff = (changes: ReadonlyArray<CarriedChange>): Map<string, CarriedTotals> => {
  const out = new Map<string, CarriedTotals>();
  for (const c of changes) {
    const t = out.get(c.staffId) ?? { goodsCenti: 0, excludedCenti: 0, kpiUnits: {}, changes: [] };
    t.goodsCenti += c.goodsCenti;
    t.excludedCenti += c.excludedCenti;
    for (const [key, qty] of Object.entries(c.kpiUnits)) t.kpiUnits[key] = (t.kpiUnits[key] ?? 0) + qty;
    t.changes.push(c);
    out.set(c.staffId, t);
  }
  return out;
};

/**
 * The baselines a lock of the receiving period records for the orders it
 * carried: each at today's figures, or at zero when it no longer earns there.
 * Without the zero, the older baseline would stay the latest and the same
 * cancellation would be taken off again in every later period.
 */
export const carriedBaselines = (
  changes: ReadonlyArray<CarriedChange>,
  today: ReadonlyMap<string, OrderBaseline>,
): OrderBaseline[] => {
  const out = new Map<string, OrderBaseline>();
  for (const c of changes) {
    const now = today.get(c.docNo);
    if (now) out.set(c.docNo, now);
    else if (!out.has(c.docNo)) {
      out.set(c.docNo, { docNo: c.docNo, staffId: c.staffId, goodsCenti: 0, excludedCenti: 0, kpiUnits: {} });
    }
  }
  return [...out.values()].sort((a, b) => a.docNo.localeCompare(b.docNo));
};
