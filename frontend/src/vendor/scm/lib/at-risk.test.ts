import { describe, expect, it } from 'vitest';
import { atRiskByRef, type AtRiskStop } from './at-risk';
import type { StopEta } from './live-eta';

const stop = (ref: string, timeRange: string | null, status: AtRiskStop['status'] = 'scheduled'): AtRiskStop => ({ ref, timeRange, status });
const eta = (lateMin: number | null): StopEta => ({ at: new Date('2026-12-10T03:00:00Z'), lateMin });
const NO_ETAS = new Map<string, StopEta>();
const at = (h: number, m = 0) => h * 60 + m;

describe('atRiskByRef: still open as the next slot starts', () => {
  const run = [stop('A', '9-12'), stop('B', '10am-1pm'), stop('C', '2pm-5pm')];

  it('flags a stop once a later slot on the same lorry has started', () => {
    expect([...atRiskByRef(run, NO_ETAS, at(10, 30))]).toEqual([['A', 'next-slot']]);
  });

  it('flags nothing before the next slot starts', () => {
    expect(atRiskByRef(run, NO_ETAS, at(9, 59)).size).toBe(0);
  });

  it('leaves out a delivered stop and a stop already Late', () => {
    expect(atRiskByRef([stop('A', '9-12', 'done'), stop('B', '10am-1pm')], NO_ETAS, at(10, 30)).size).toBe(0);
    expect(atRiskByRef([stop('A', '9-12', 'overdue'), stop('B', '10am-1pm')], NO_ETAS, at(10, 30)).size).toBe(0);
  });

  it('still flags a stop the crew has reached but not finished', () => {
    expect(atRiskByRef([stop('A', '9-12', 'active'), stop('B', '10am-1pm')], NO_ETAS, at(10, 30)).get('A')).toBe('next-slot');
  });

  it('reads bare AM / PM slots and the office "TIME AROUND" wording', () => {
    expect(atRiskByRef([stop('A', 'AM'), stop('B', 'PM')], NO_ETAS, at(12, 5)).get('A')).toBe('next-slot');
    expect(atRiskByRef([stop('A', 'TIME AROUND 9AM TO 11AM'), stop('B', '10am-1pm')], NO_ETAS, at(10, 30)).get('A')).toBe('next-slot');
  });

  it('a stop sharing its slot with the rest, or with no readable slot, has no next slot', () => {
    expect(atRiskByRef([stop('A', '9-12'), stop('B', '9-12')], NO_ETAS, at(11)).size).toBe(0);
    expect(atRiskByRef([stop('A', null), stop('B', '10am-1pm')], NO_ETAS, at(10, 30)).size).toBe(0);
  });

  it('is off on any day but today (no clock given)', () => {
    expect(atRiskByRef(run, NO_ETAS, null).size).toBe(0);
  });
});

describe('atRiskByRef: live ETA after the slot end', () => {
  it('flags an open stop whose ETA lands after its slot, not one inside it', () => {
    const run = [stop('A', '9-12'), stop('B', '2pm-5pm')];
    const etas = new Map([['A', eta(0)], ['B', eta(15)]]);
    expect([...atRiskByRef(run, etas, at(10))]).toEqual([['B', 'eta']]);
  });

  it('leaves out a Late stop even when its ETA is late', () => {
    expect(atRiskByRef([stop('A', '9-12', 'overdue')], new Map([['A', eta(40)]]), at(12, 30)).size).toBe(0);
  });

  it('names the ETA reason when both rules fire', () => {
    expect(atRiskByRef([stop('A', '9-12'), stop('B', '10am-1pm')], new Map([['A', eta(5)]]), at(10, 30)).get('A')).toBe('eta');
  });
});
