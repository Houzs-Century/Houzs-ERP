import { describe, it, expect } from 'vitest';
import { addressKey, mergePackOrders, expandRefs, mergeStops, expandSequence, expandPack } from './same-address';
import { packProposals, type PackOrder, type PackLorry } from './capacity-pack';
import { buildSequenceProposal } from './sequence-stops';

const HOME = { address1: '12, Jalan Mawar 3', address2: 'Taman Melati', postcode: '53100', state: 'Kuala Lumpur', country: 'Malaysia' };
const OTHER = { ...HOME, address1: '14, Jalan Mawar 3' };

function order(ref: string, sets: number, revenueSen = 0, hasFurniture = false, zone = 'KL'): PackOrder {
  return { ref, zone, sets, revenueSen, hasFurniture };
}

describe('addressKey', () => {
  it('ignores case and punctuation', () => {
    expect(addressKey('KL', HOME)).toBe(addressKey('KL', { ...HOME, address1: '12 JALAN MAWAR 3.', address2: 'taman melati' }));
  });

  it('is null for an empty address, and set for a real one', () => {
    expect(addressKey('KL', { address1: ' ', postcode: null })).toBeNull();
    expect(addressKey('KL', HOME)).not.toBeNull();
  });

  it('is null with no street line, and set once a street line is added', () => {
    const streetless = { address1: '', address2: ' ', postcode: '53100', state: 'Kuala Lumpur', country: 'Malaysia' };
    expect(addressKey('KL', streetless)).toBeNull();
    expect(addressKey('KL', { ...streetless, address2: 'Taman Melati' })).not.toBeNull();
  });
});

describe('mergePackOrders', () => {
  it('collapses two SOs at one address into one order with summed sets and revenue', () => {
    const keyByRef = new Map([['A', addressKey('KL', HOME)], ['B', addressKey('KL', HOME)]]);
    const r = mergePackOrders([order('A', 2, 100, false), order('B', 3, 250, true)], (o) => keyByRef.get(o.ref)!);
    expect(r.orders).toEqual([{ ref: 'A', zone: 'KL', sets: 5, revenueSen: 350, hasFurniture: true }]);
    expect(r.members.get('A')).toEqual(['A', 'B']);
  });

  it('merges the same address typed with different case and punctuation', () => {
    const keyByRef = new Map([['A', addressKey('KL', HOME)], ['B', addressKey('KL', { ...HOME, address1: '12 jalan MAWAR 3' })]]);
    expect(mergePackOrders([order('A', 1), order('B', 1)], (o) => keyByRef.get(o.ref)!).orders).toHaveLength(1);
  });

  it('does not merge different addresses', () => {
    const keyByRef = new Map([['A', addressKey('KL', HOME)], ['B', addressKey('KL', OTHER)], ['C', addressKey('KL', HOME)]]);
    const r = mergePackOrders([order('A', 1), order('B', 1), order('C', 1)], (o) => keyByRef.get(o.ref)!);
    expect(r.orders.map((o) => o.ref)).toEqual(['A', 'B']);
    expect(r.members.get('A')).toEqual(['A', 'C']);
    expect(r.members.get('B')).toEqual(['B']);
  });

  it('does not merge empty addresses, but merges the same orders once they have one', () => {
    const empty = new Map([['A', addressKey('KL', {})], ['B', addressKey('KL', {})]]);
    expect(mergePackOrders([order('A', 1), order('B', 1)], (o) => empty.get(o.ref)!).orders).toHaveLength(2);
    const filled = new Map([['A', addressKey('KL', HOME)], ['B', addressKey('KL', HOME)]]);
    expect(mergePackOrders([order('A', 1), order('B', 1)], (o) => filled.get(o.ref)!).orders).toHaveLength(1);
  });

  it('does not merge one address in two zones, but merges it in one zone', () => {
    const twoZones = new Map([['A', addressKey('KL', HOME)], ['B', addressKey('PJ', HOME)]]);
    expect(mergePackOrders([order('A', 1), order('B', 1, 0, false, 'PJ')], (o) => twoZones.get(o.ref)!).orders).toHaveLength(2);
    const oneZone = new Map([['A', addressKey('PJ', HOME)], ['B', addressKey('PJ', HOME)]]);
    expect(mergePackOrders([order('A', 1, 0, false, 'PJ'), order('B', 1, 0, false, 'PJ')], (o) => oneZone.get(o.ref)!).orders).toHaveLength(1);
  });

  it('keeps A and B on one lorry where packing them apart would split them', () => {
    const lorries: PackLorry[] = [
      { id: 'l1', plate: 'L1', maxSets: 10, maxRevenueSen: null, layer: 'SETS' },
      { id: 'l2', plate: 'L2', maxSets: 10, maxRevenueSen: null, layer: 'SETS' },
    ];
    const config = { startDate: '2026-08-01', klangValleyZones: ['KL'], defaultMaxSets: 10, defaultMaxRevenueSen: 3_000_000 };
    const orders = [order('A', 4), order('C', 5), order('B', 4)];
    const apart = packProposals({ orders, lorries, config });
    expect(apart.days[0].lorries.map((l) => l.orders)).toEqual([['A', 'C'], ['B']]);

    const keyByRef = new Map([['A', addressKey('KL', HOME)], ['B', addressKey('KL', HOME)], ['C', addressKey('KL', OTHER)]]);
    const merged = mergePackOrders(orders, (o) => keyByRef.get(o.ref)!);
    const together = packProposals({ orders: merged.orders, lorries, config });
    expect(together.days[0].lorries.map((l) => expandRefs(l.orders, merged.members))).toEqual([['A', 'B'], ['C']]);
  });
});

describe('expandPack', () => {
  it('gives each SO its own sets and revenue while the lorry keeps the merged load', () => {
    const lorries: PackLorry[] = [{ id: 'l1', plate: 'L1', maxSets: 10, maxRevenueSen: null, layer: 'SETS' }];
    const config = { startDate: '2026-08-01', klangValleyZones: ['KL'], defaultMaxSets: 10, defaultMaxRevenueSen: 3_000_000 };
    const merged = mergePackOrders([order('A', 2, 100), order('B', 3, 250)], () => 'k');
    const packed = packProposals({ orders: merged.orders, lorries, config });
    const perSo = new Map([['A', { sets: 2, revenueSen: 100 }], ['B', { sets: 3, revenueSen: 250 }]]);
    const out = expandPack(packed, merged.members, perSo);

    expect(out.proposals.map((p) => [p.ref, p.sets, p.revenueSen, p.lorryId])).toEqual([['A', 2, 100, 'l1'], ['B', 3, 250, 'l1']]);
    expect(out.days[0].lorries[0]).toMatchObject({ orders: ['A', 'B'], sets: 5 });
  });

  it('lists every SO of an unassigned merged order', () => {
    const config = { startDate: '2026-08-01', klangValleyZones: ['KL'], defaultMaxSets: 10, defaultMaxRevenueSen: 3_000_000 };
    const merged = mergePackOrders([order('A', 2), order('B', 3)], () => 'k');
    const packed = packProposals({ orders: merged.orders, lorries: [], config });
    const out = expandPack(packed, merged.members, new Map([['A', { sets: 2, revenueSen: 0 }], ['B', { sets: 3, revenueSen: 0 }]]));
    expect(out.unassigned.map((u) => u.ref)).toEqual(['A', 'B']);
  });
});

describe('expandRefs', () => {
  it('replaces each lead by its members in place and passes unknown refs through', () => {
    const members = new Map([['A', ['A', 'B']], ['C', ['C']]]);
    expect(expandRefs(['C', 'A', 'X'], members)).toEqual(['C', 'A', 'B', 'X']);
  });
});

describe('mergeStops', () => {
  it('sums service and keeps the narrower window', () => {
    const r = mergeStops([
      { ref: 'A', key: 'k', serviceMinutes: 30, earliestMin: 540, latestMin: 1080 },
      { ref: 'B', key: 'k', serviceMinutes: 45, earliestMin: 540, latestMin: 720 },
    ], (s) => s.key);
    expect(r.stops).toEqual([{ ref: 'A', key: 'k', serviceMinutes: 75, earliestMin: 540, latestMin: 720 }]);
    expect(r.members.get('A')).toEqual(['A', 'B']);
  });

  it('takes a bounded window over an unbounded one', () => {
    const r = mergeStops([
      { ref: 'A', key: 'k', serviceMinutes: 30, earliestMin: null, latestMin: null },
      { ref: 'B', key: 'k', serviceMinutes: 30, earliestMin: 540, latestMin: 720 },
    ], (s) => s.key);
    expect(r.stops[0]).toMatchObject({ ref: 'A', earliestMin: 540, latestMin: 720 });
  });

  it('keeps an earliest-only bound and a latest-only bound together', () => {
    const r = mergeStops([
      { ref: 'A', key: 'k', serviceMinutes: 30, earliestMin: 540, latestMin: null },
      { ref: 'B', key: 'k', serviceMinutes: 30, earliestMin: null, latestMin: 720 },
    ], (s) => s.key);
    expect(r.stops[0]).toMatchObject({ ref: 'A', earliestMin: 540, latestMin: 720 });
  });

  it('falls back to the narrowest full window when the windows do not overlap, else the first', () => {
    const apart = mergeStops([
      { ref: 'A', key: 'k', serviceMinutes: 30, earliestMin: 540, latestMin: 720 },
      { ref: 'B', key: 'k', serviceMinutes: 30, earliestMin: 780, latestMin: 900 },
    ], (s) => s.key);
    expect(apart.stops[0]).toMatchObject({ earliestMin: 780, latestMin: 900 });
    const halfOpen = mergeStops([
      { ref: 'A', key: 'k', serviceMinutes: 30, earliestMin: 900, latestMin: null },
      { ref: 'B', key: 'k', serviceMinutes: 30, earliestMin: null, latestMin: 600 },
    ], (s) => s.key);
    expect(halfOpen.stops[0]).toMatchObject({ earliestMin: 900, latestMin: null });
  });

  it('does not merge stops with no key, but merges stops sharing one', () => {
    const none = mergeStops([
      { ref: 'A', key: null, serviceMinutes: 30, earliestMin: null, latestMin: null },
      { ref: 'B', key: null, serviceMinutes: 30, earliestMin: null, latestMin: null },
    ], (s) => s.key);
    expect(none.stops.map((s) => s.ref)).toEqual(['A', 'B']);
    const shared = mergeStops([
      { ref: 'A', key: 'k', serviceMinutes: 30, earliestMin: null, latestMin: null },
      { ref: 'B', key: 'k', serviceMinutes: 30, earliestMin: null, latestMin: null },
    ], (s) => s.key);
    expect(shared.stops.map((s) => s.ref)).toEqual(['A']);
  });
});

describe('expandSequence', () => {
  it('puts B right after A with A\'s times and leaves the totals alone', () => {
    const inputs = [
      { ref: 'A', key: 'k', serviceMinutes: 30, earliestMin: null, latestMin: null },
      { ref: 'C', key: 'j', serviceMinutes: 30, earliestMin: null, latestMin: null },
      { ref: 'B', key: 'k', serviceMinutes: 30, earliestMin: null, latestMin: null },
    ];
    const merged = mergeStops(inputs, (s) => s.key);
    const travelSeconds = [[0, 600, 1200], [600, 0, 600], [1200, 600, 0]];
    const distanceMetres = [[0, 5000, 10000], [5000, 0, 5000], [10000, 5000, 0]];
    const proposal = buildSequenceProposal({ departMin: 540, stops: merged.stops, travelSeconds, distanceMetres });
    const out = expandSequence(proposal, merged.members, inputs);

    expect(out.sequence.map((s) => s.ref)).toEqual(['A', 'B', 'C']);
    const [a, b] = out.sequence;
    expect(out.sequence.map((s) => s.order)).toEqual([1, 2, 3]);
    expect(b).toEqual({ ...a, ref: 'B', order: 2, travelMinutes: 0, distanceMetres: 0, legDistanceM: 0, legDurationS: 0, waitMinutes: 0 });
    expect(out.sequence.reduce((n, s) => n + s.legDistanceM, 0)).toBe(proposal.sequence.reduce((n, s) => n + s.legDistanceM, 0));
    expect(a.arrivalTime).toBe('09:10');
    expect(out.totalTravelMinutes).toBe(proposal.totalTravelMinutes);
    expect(out.totalDistanceMetres).toBe(proposal.totalDistanceMetres);
    expect(out.returnTime).toBe(proposal.returnTime);
  });

  it('shows each SO its own service and window, flags it against its own window, and keeps the stop count', () => {
    const inputs = [
      { ref: 'A', key: 'k', serviceMinutes: 30, earliestMin: 540, latestMin: 720 },
      { ref: 'B', key: 'k', serviceMinutes: 45, earliestMin: 780, latestMin: 900 },
    ];
    const merged = mergeStops(inputs, (s) => s.key);
    const proposal = buildSequenceProposal({ departMin: 540, stops: merged.stops, travelSeconds: [[0, 600], [600, 0]], distanceMetres: [[0, 5000], [5000, 0]] });
    const out = expandSequence(proposal, merged.members, inputs);

    expect(out.sequence.map((s) => [s.ref, s.serviceMinutes, s.earliestTime, s.latestTime, s.startServiceTime, s.finishTime, s.windowViolated])).toEqual([
      ['A', 30, '09:00', '12:00', '13:00', '14:15', true],
      ['B', 45, '13:00', '15:00', '13:00', '14:15', false],
    ]);
    expect(out.windowViolations).toBe(0);
  });
});
