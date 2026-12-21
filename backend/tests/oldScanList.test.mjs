import { describe, expect, test } from 'vitest';
import { nextOldScanList, readFirst } from '../scripts/lib/old-scan-list.mjs';

const doc = (id, kind = 'PI') => ({ kind, jobId: `job-${id}`, companyId: 1, docId: id, docNo: `NO-${id}` });

describe('nextOldScanList', () => {
  test('a first batch takes only so many, mixed by document id', () => {
    const state = nextOldScanList(null, [doc('c'), doc('a', 'GR'), doc('b')], 2);
    expect(state).toEqual({ total: 2, attached: 0, hadFiles: [], missed: [], todo: [doc('a', 'GR'), doc('b')] });
  });

  test('the rest adds to what the first batch did and skips what it could not read', () => {
    const before = { total: 2, attached: 1, hadFiles: [], missed: ['NO-a'], todo: [] };
    expect(nextOldScanList(before, [doc('a'), doc('c')], null)).toEqual({ total: 3, attached: 1, hadFiles: [], missed: ['NO-a'], todo: [doc('c')] });
  });

  test('refuses while a list is running', () => {
    expect(() => nextOldScanList({ total: 1, attached: 0, hadFiles: [], missed: [], todo: [doc('a')] }, [], null)).toThrow('still running');
  });
});

test('readFirst: absent means all, anything but a whole number above 0 is refused', () => {
  expect([readFirst(undefined), readFirst(' '), readFirst('40')]).toEqual([null, null, 40]);
  for (const v of ['0', '-1', '4.5', 'all']) expect(() => readFirst(v)).toThrow('FIRST');
});
