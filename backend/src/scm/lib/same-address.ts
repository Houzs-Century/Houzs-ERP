import type { PackOrder, PackResult } from './capacity-pack';
import type { SequenceProposal, SequenceStopInput } from './sequence-stops';
import { composeAddress, normalizeAddress } from './geocode';
import { minutesToTime, timeToMinutes } from './propose-route';

/** Lead ref -> every SO ref at that stop, lead first. */
export type Members = Map<string, string[]>;

/** Merge key for SOs delivered as one stop: zone plus normalised address. PURE. null (no street line) = never merges. */
export function addressKey(zone: string, parts: Parameters<typeof composeAddress>[0]): string | null {
  if (normalizeAddress(`${parts.address1 ?? ''} ${parts.address2 ?? ''}`) === '') return null;
  return `${zone}|${normalizeAddress(composeAddress(parts))}`;
}

function groupByKey<T extends { ref: string }>(items: readonly T[], keyOf: (item: T) => string | null): T[][] {
  const groups: T[][] = [];
  const byKey = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = key === null ? undefined : byKey.get(key);
    if (group) { group.push(item); continue; }
    const fresh = [item];
    groups.push(fresh);
    if (key !== null) byKey.set(key, fresh);
  }
  return groups;
}

function membersOf<T extends { ref: string }>(groups: T[][]): Members {
  return new Map(groups.map((g) => [g[0].ref, g.map((x) => x.ref)]));
}

/** Collapse orders sharing a non-null key into one order led by the first. PURE. */
export function mergePackOrders(orders: readonly PackOrder[], keyOf: (order: PackOrder) => string | null): { orders: PackOrder[]; members: Members } {
  const groups = groupByKey(orders, keyOf);
  return {
    orders: groups.map((g) => ({
      ref: g[0].ref,
      zone: g[0].zone,
      sets: g.reduce((n, o) => n + o.sets, 0),
      revenueSen: g.reduce((n, o) => n + o.revenueSen, 0),
      hasFurniture: g.some((o) => o.hasFurniture),
    })),
    members: membersOf(groups),
  };
}

/** Replace each lead ref by its members, at the lead's position. PURE. */
export function expandRefs(refs: readonly string[], members: Members): string[] {
  return refs.flatMap((ref) => members.get(ref) ?? [ref]);
}

/** Pack result back to one proposal per SO with that SO's own sets and revenue; lorries keep the merged load. PURE. */
export function expandPack(packed: PackResult, members: Members, perSo: Map<string, { sets: number; revenueSen: number }>): PackResult {
  return {
    proposals: packed.proposals.flatMap((p) => expandRefs([p.ref], members).map((ref) => ({ ...p, ref, sets: perSo.get(ref)!.sets, revenueSen: perSo.get(ref)!.revenueSen }))),
    days: packed.days.map((d) => ({ ...d, lorries: d.lorries.map((l) => ({ ...l, orders: expandRefs(l.orders, members) })) })),
    unassigned: packed.unassigned.flatMap((u) => expandRefs([u.ref], members).map((ref) => ({ ...u, ref }))),
  };
}

const bounds = (xs: (number | null)[]) => xs.filter((x): x is number => x !== null);

function mergedWindow(g: readonly SequenceStopInput[]): Pick<SequenceStopInput, 'earliestMin' | 'latestMin'> {
  const earliests = bounds(g.map((s) => s.earliestMin));
  const latests = bounds(g.map((s) => s.latestMin));
  const earliestMin = earliests.length ? Math.max(...earliests) : null;
  const latestMin = latests.length ? Math.min(...latests) : null;
  if (earliestMin === null || latestMin === null || earliestMin <= latestMin) return { earliestMin, latestMin };
  const full = g.filter((s) => s.earliestMin !== null && s.latestMin !== null);
  const pick = full.length ? full.reduce((a, b) => (b.latestMin! - b.earliestMin! < a.latestMin! - a.earliestMin! ? b : a)) : g[0];
  return { earliestMin: pick.earliestMin, latestMin: pick.latestMin };
}

/** One stop per non-null key: service summed; window = overlap of the members' windows, or the narrowest full one if they do not overlap. PURE. */
export function mergeStops<T extends SequenceStopInput>(stops: readonly T[], keyOf: (stop: T) => string | null): { stops: T[]; members: Members } {
  const groups = groupByKey(stops, keyOf);
  return {
    stops: groups.map((g) => ({ ...g[0], serviceMinutes: g.reduce((n, s) => n + s.serviceMinutes, 0), ...mergedWindow(g) })),
    members: membersOf(groups),
  };
}

/** Each lead's stop followed by a copy per other member: same times, no drive, own stop number; each row shows its SO's own service and window from `own`; windowViolations still counts stops. PURE. */
export function expandSequence(proposal: SequenceProposal, members: Members, own: readonly SequenceStopInput[]): SequenceProposal {
  const ownByRef = new Map(own.map((s) => [s.ref, s]));
  return {
    ...proposal,
    sequence: proposal.sequence
      .flatMap((stop) => (members.get(stop.ref) ?? [stop.ref]).map((ref, i) => {
        const so = ownByRef.get(ref)!;
        const start = timeToMinutes(stop.startServiceTime);
        return {
          ...stop,
          ...(i === 0 ? {} : { travelMinutes: 0, distanceMetres: 0, legDistanceM: 0, legDurationS: 0, waitMinutes: 0 }),
          ref,
          serviceMinutes: so.serviceMinutes,
          earliestTime: minutesToTime(so.earliestMin),
          latestTime: minutesToTime(so.latestMin),
          windowViolated: so.latestMin !== null && start !== null && start > so.latestMin,
        };
      }))
      .map((stop, i) => ({ ...stop, order: i + 1 })),
  };
}
