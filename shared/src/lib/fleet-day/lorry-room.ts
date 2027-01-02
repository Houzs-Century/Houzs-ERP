/** Stops a lorry takes in a day when its own limit is blank (owner 2027-01-02, from the December runs). */
export const USUAL_MAX_STOPS = 6;
/** Sets a lorry takes when its own limit is blank; the delivery proposals use the same number (DEFAULT_CAPACITY). */
export const USUAL_MAX_SETS = 10;

export type RoomStatus = 'room' | 'full' | 'over' | 'not_counted' | 'off';

/** What one lorry carries on one day. `maxSets` null = this lorry fills by order value, not by sets. */
export type LorryRoom = {
  lorryId: string;
  plate: string;
  sets: number;
  stops: number;
  maxSets: number | null;
  maxStops: number;
  /** Sets inside `sets` held for goods picked up at a supplier. */
  keptSets: number;
  /** Jobs inside `stops` with no item list, so no sets are counted for them. */
  jobsWithoutItems: number;
  /** A set-up, dismantle, transfer or workshop job that day: its space is not known. */
  otherWork: boolean;
  /** In the workshop, broken down or papers expired that day. */
  offRoad: boolean;
};

/** GET /api/scm/fleet-day/room. */
export type FleetDayRoom = { date: string; lorries: LorryRoom[]; someCompaniesHidden: boolean };

type Used = Pick<LorryRoom, 'sets' | 'stops' | 'maxSets' | 'maxStops' | 'otherWork' | 'offRoad'>;

export function roomStatus(r: Used): RoomStatus {
  if (r.offRoad) return 'off';
  if (r.otherWork) return 'not_counted';
  const sets = r.maxSets == null ? Infinity : r.maxSets - r.sets;
  const stops = r.maxStops - r.stops;
  if (sets < 0 || stops < 0) return 'over';
  return sets === 0 || stops === 0 ? 'full' : 'room';
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The one line a lorry card shows, e.g. "Room for 1 set and 2 stops". */
export function roomText(r: Used): string {
  const sets = r.maxSets == null ? null : r.maxSets - r.sets;
  const stops = r.maxStops - r.stops;
  switch (roomStatus(r)) {
    case 'off': return 'Off the road';
    case 'not_counted': return 'Other work that day, room not counted';
    case 'over': return `Over by ${[sets != null && sets < 0 ? count(-sets, 'set') : '', stops < 0 ? count(-stops, 'stop') : ''].filter(Boolean).join(' and ')}`;
    case 'full': return 'Full for the day';
    case 'room': return `Room for ${[sets == null ? '' : count(sets, 'set'), count(stops, 'stop')].filter(Boolean).join(' and ')}`;
  }
}
