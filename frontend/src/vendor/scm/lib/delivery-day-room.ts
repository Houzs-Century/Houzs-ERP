type DayOff = { from: string; to: string };

/** Reply of POST /delivery-zones/day-room (backend/src/scm/routes/delivery-day-room.ts). */
export type DayRoomResponse = {
  from: string;
  to: string;
  sets: Record<string, number>;
  lorries: Array<{
    plate: string;
    warehouseIds: string[];
    maxSets: number | null;
    maxRevenueSen: number | null;
    layer: 'SETS' | 'REVENUE' | 'BOTH';
    off: DayOff[];
  }>;
  drivers: number;
  leave: Array<{ driverId: string; name: string | null; from: string; to: string }>;
  locks: Array<{ warehouseId: string | null; date: string }>;
};

export type Load = { sets: number; revenueSen: number };

/** One day's own-lorry room for one warehouse, before the order being placed. */
export type DayRoomView = {
  setsUsed: number;
  setsCap: number | null;
  lorriesOut: number;
  lorriesTotal: number;
  lorriesOff: string[];
  driversOff: string[];
};
export type DayCheck =
  | { ok: true; view: DayRoomView | null }
  | { ok: false; why: 'locked' | 'no_lorry' | 'full_sets' | 'full_value'; view: DayRoomView | null };

export type DayRoom = {
  from: string;
  to: string;
  setsOf: (docNo: string) => number;
  check: (warehouseId: string | null, date: string, need: Load) => DayCheck;
  add: (warehouseId: string | null, date: string, load: Load) => void;
};

const DEFAULT_MAX_SETS = 10;
const DEFAULT_MAX_REVENUE_SEN = 3_000_000;
const covers = (d: DayOff, date: string) => d.from <= date && date <= d.to;
const sumOfLargest = (caps: number[], n: number) => [...caps].sort((a, b) => b - a).slice(0, n).reduce((x, y) => x + y, 0);

/** A tally of what each day already carries against the own lorries that serve a warehouse. A lorry
 *  goes out once a day with one in-house driver. A warehouse no own lorry serves has no room figure. */
export function openDayRoom(res: DayRoomResponse): DayRoom {
  const used = new Map<string, Map<string | null, Load>>();
  const serving = (wh: string | null) => res.lorries.filter((l) => l.warehouseIds.length === 0 || (wh != null && l.warehouseIds.includes(wh)));
  const usedOn = (pool: DayRoomResponse['lorries'], date: string): Load => {
    let sets = 0; let revenueSen = 0;
    for (const [wh, load] of used.get(date) ?? []) {
      if (!serving(wh).some((l) => pool.includes(l))) continue;
      sets += load.sets; revenueSen += load.revenueSen;
    }
    return { sets, revenueSen };
  };

  return {
    from: res.from,
    to: res.to,
    setsOf: (docNo) => res.sets[docNo] ?? 0,
    add: (wh, date, load) => {
      const onDay = used.get(date) ?? new Map<string | null, Load>();
      used.set(date, onDay);
      const had = onDay.get(wh) ?? { sets: 0, revenueSen: 0 };
      onDay.set(wh, { sets: had.sets + load.sets, revenueSen: had.revenueSen + load.revenueSen });
    },
    check: (wh, date, need) => {
      if (res.locks.some((l) => l.date === date && (l.warehouseId == null || l.warehouseId === wh))) return { ok: false, why: 'locked', view: null };
      const pool = serving(wh);
      if (pool.length === 0) return { ok: true, view: null };
      const up = pool.filter((l) => !l.off.some((o) => covers(o, date)));
      const away = new Map(res.leave.filter((l) => covers(l, date)).map((l) => [l.driverId, l.name ?? 'A driver']));
      const out = res.drivers > 0 ? Math.min(up.length, Math.max(0, res.drivers - away.size)) : up.length;
      const setsCap = sumOfLargest(up.map((l) => (l.layer === 'REVENUE' ? Infinity : l.maxSets ?? DEFAULT_MAX_SETS)), out);
      const valueCap = sumOfLargest(up.map((l) => (l.layer === 'SETS' ? Infinity : l.maxRevenueSen ?? DEFAULT_MAX_REVENUE_SEN)), out);
      const now = usedOn(pool, date);
      const view: DayRoomView = {
        setsUsed: now.sets,
        setsCap: Number.isFinite(setsCap) ? setsCap : null,
        lorriesOut: out,
        lorriesTotal: pool.length,
        lorriesOff: pool.filter((l) => !up.includes(l)).map((l) => l.plate),
        driversOff: [...away.values()],
      };
      if (out === 0) return { ok: false, why: 'no_lorry', view };
      if (now.sets > 0 && now.sets + need.sets > setsCap) return { ok: false, why: 'full_sets', view };
      if (now.revenueSen > 0 && now.revenueSen + need.revenueSen > valueCap) return { ok: false, why: 'full_value', view };
      return { ok: true, view };
    },
  };
}

export type DayRoomAsk = { soDocNos: string[]; from: string; to: string };
