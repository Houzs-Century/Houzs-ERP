import { describe, expect, test } from 'vitest';
import {
  DEFAULT_UNLOAD_MIN, doTrackState, earlierStops, lorryStartedAt, unloadLeftMin, unloadRuleMin, type TrackDo,
} from '../src/scm/lib/so-live-lorries';

const DAY = { from: '2026-12-14T16:00:00.000Z', to: '2026-12-15T16:00:00.000Z' };
const TODAY = '2026-12-15';
const mk = (over: Partial<TrackDo> & { id: string }): TrackDo => ({
  soDocNo: `SO-${over.id}`, status: 'LOADED', date: TODAY, departedAt: null, arrivedAt: null, deliveredAt: null,
  buildingType: null, companyId: 1, ...over,
});

describe('doTrackState', () => {
  test('a delivered or signed DO is closed whatever the lorry does', () => {
    expect(doTrackState(mk({ id: 'a', status: 'DELIVERED' }), 'L1', TODAY, '2026-12-15T02:00:00Z')).toBe('delivered');
    expect(doTrackState(mk({ id: 'a', deliveredAt: '2026-12-15T03:00:00Z' }), 'L1', TODAY, null)).toBe('delivered');
  });
  test('Arrived closes the map before Delivered', () => {
    expect(doTrackState(mk({ id: 'a', arrivedAt: '2026-12-15T03:00:00Z' }), 'L1', TODAY, '2026-12-15T02:00:00Z')).toBe('arrived');
  });
  test('a later delivery day waits, even when its lorry is out today', () => {
    expect(doTrackState(mk({ id: 'a', date: '2026-12-16' }), 'L1', TODAY, '2026-12-15T02:00:00Z')).toBe('later');
  });
  test('no lorry in the DO crew = no map', () => {
    expect(doTrackState(mk({ id: 'a' }), null, TODAY, null)).toBe('unassigned');
  });
  test('the map opens when the lorry starts driving on ANY of its DOs today', () => {
    expect(doTrackState(mk({ id: 'a' }), 'L1', TODAY, null)).toBe('before');
    expect(doTrackState(mk({ id: 'a' }), 'L1', TODAY, '2026-12-15T02:12:00Z')).toBe('live');
  });
});

describe('lorryStartedAt', () => {
  test('earliest On the way inside today; yesterday does not count', () => {
    const dos = [
      mk({ id: 'y', departedAt: '2026-12-14T03:00:00Z' }),
      mk({ id: 'b', departedAt: '2026-12-15T04:00:00Z' }),
      mk({ id: 'c', departedAt: '2026-12-15T02:12:00Z' }),
    ];
    expect(lorryStartedAt(dos, DAY.from, DAY.to)).toBe('2026-12-15T02:12:00Z');
    expect(lorryStartedAt([dos[0]], DAY.from, DAY.to)).toBeNull();
  });
});

describe('earlierStops', () => {
  const self = mk({ id: 's', soDocNo: 'SO-3' });
  test('none once the driver tapped On the way to this customer alone', () => {
    const other = mk({ id: 'o', soDocNo: 'SO-1' });
    expect(earlierStops({ ...self, departedAt: '2026-12-15T02:00:00Z' }, ['SO-1', 'SO-3'], [other])).toEqual([]);
  });
  test('several DOs tapped On the way together: run order decides, else tap order', () => {
    const me = { ...self, departedAt: '2026-12-15T02:01:00Z' };
    const first = mk({ id: 'f', soDocNo: 'SO-1', departedAt: '2026-12-15T02:02:00Z' });
    const later = mk({ id: 'l', soDocNo: 'SO-4', departedAt: '2026-12-15T02:00:00Z' });
    expect(earlierStops(me, ['SO-1', 'SO-3', 'SO-4'], [first, later]).map((d) => d.id)).toEqual(['f']);
    expect(earlierStops(me, [], [first, later]).map((d) => d.id)).toEqual(['l']);
  });
  test('a customer the lorry left before driving here is not ahead', () => {
    const me = { ...self, departedAt: '2026-12-15T04:00:00Z' };
    const leftBehind = mk({ id: 'x', soDocNo: 'SO-1', arrivedAt: '2026-12-15T03:00:00Z' });
    const atNow = mk({ id: 'y', soDocNo: 'SO-2', arrivedAt: '2026-12-15T04:20:00Z' });
    expect(earlierStops(me, [], [leftBehind, atNow]).map((d) => d.id)).toEqual(['y']);
  });
  test('stops ahead in run order, the one it is at first, done ones dropped', () => {
    const at = mk({ id: 'at', soDocNo: 'SO-2', arrivedAt: '2026-12-15T02:30:00Z' });
    const ahead = mk({ id: 'ahead', soDocNo: 'SO-1' });
    const done = mk({ id: 'done', soDocNo: 'SO-0', status: 'DELIVERED' });
    const after = mk({ id: 'after', soDocNo: 'SO-4' });
    const got = earlierStops(self, ['SO-0', 'SO-1', 'SO-2', 'SO-3', 'SO-4'], [after, ahead, done, at]);
    expect(got.map((d) => d.id)).toEqual(['at', 'ahead']);
  });
  test('a stop the lorry is driving to counts even when it is not in the run', () => {
    const driving = mk({ id: 'd', soDocNo: 'SO-9', departedAt: '2026-12-15T02:00:00Z' });
    expect(earlierStops(self, [], [driving]).map((d) => d.id)).toEqual(['d']);
  });
  test('a second DO of the same SO is not a stop before yours', () => {
    const sibling = mk({ id: 'sib', soDocNo: 'SO-3', departedAt: '2026-12-15T02:00:00Z' });
    expect(earlierStops(self, ['SO-3'], [sibling])).toEqual([]);
  });
});

describe('unloading', () => {
  test('building-type rule, default 90 for an unknown type', () => {
    const rules = new Map([['landed', 60], ['condo', 90]]);
    expect(unloadRuleMin(rules, ' Landed ')).toBe(60);
    expect(unloadRuleMin(rules, 'Warehouse')).toBe(DEFAULT_UNLOAD_MIN);
    expect(unloadRuleMin(rules, null)).toBe(90);
  });
  test('time already on site comes off, never below zero', () => {
    const now = Date.parse('2026-12-15T03:00:00Z');
    expect(unloadLeftMin(90, null, now)).toBe(90);
    expect(unloadLeftMin(90, '2026-12-15T02:30:00Z', now)).toBe(60);
    expect(unloadLeftMin(60, '2026-12-15T01:00:00Z', now)).toBe(0);
  });
});
