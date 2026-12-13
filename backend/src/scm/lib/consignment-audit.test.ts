import { describe, expect, test } from 'vitest';
import { classifyConsignmentWrite, diffRows, diffLines } from './consignment-audit';

describe('classifyConsignmentWrite', () => {
  test('reads are never recorded', () => {
    expect(classifyConsignmentWrite('GET', ['abc'])).toBeNull();
  });
  test('create, header, cancel, status, post', () => {
    expect(classifyConsignmentWrite('POST', [])).toEqual({ kind: 'create' });
    expect(classifyConsignmentWrite('POST', ['from-pcos'])).toEqual({ kind: 'create' });
    expect(classifyConsignmentWrite('PATCH', ['p1'])).toEqual({ kind: 'header', key: 'p1', action: 'UPDATE' });
    expect(classifyConsignmentWrite('PATCH', ['p1', 'cancel'])).toEqual({ kind: 'header', key: 'p1', action: 'CANCEL' });
    expect(classifyConsignmentWrite('PATCH', ['p1', 'status'])).toEqual({ kind: 'header', key: 'p1', action: 'STATUS' });
    expect(classifyConsignmentWrite('PATCH', ['p1', 'post'])).toEqual({ kind: 'header', key: 'p1', action: 'POST' });
  });
  test('the legacy no-op submit is not recorded', () => {
    expect(classifyConsignmentWrite('PATCH', ['p1', 'submit'])).toBeNull();
  });
  test('lines, photos, payments', () => {
    expect(classifyConsignmentWrite('POST', ['p1', 'items'])).toEqual({ kind: 'lines', key: 'p1', note: null });
    expect(classifyConsignmentWrite('DELETE', ['p1', 'items', 'i1'])).toEqual({ kind: 'lines', key: 'p1', note: null });
    expect(classifyConsignmentWrite('DELETE', ['p1', 'items', 'i1', 'photos', 'k'])).toEqual({ kind: 'lines', key: 'p1', note: 'Line photo removed' });
    expect(classifyConsignmentWrite('POST', ['p1', 'payments'])).toEqual({ kind: 'payment', key: 'p1', note: 'Payment recorded' });
  });
});

describe('diffRows / diffLines', () => {
  test('only moved columns, bookkeeping columns skipped', () => {
    expect(diffRows({ id: 1, notes: 'a', updated_at: 'x', status: 'S' }, { id: 1, notes: 'b', updated_at: 'y', status: 'S' }))
      .toEqual([{ field: 'notes', from: 'a', to: 'b' }]);
  });
  test('a line added, removed and changed', () => {
    const d = diffLines(
      [{ id: 'a', item_code: 'BF-01', qty: 1, fk: 'p' }, { id: 'b', item_code: 'LEG-2', qty: 4, fk: 'p' }],
      [{ id: 'a', item_code: 'BF-01', qty: 3, fk: 'p' }, { id: 'c', item_code: 'SEAT-9', qty: 1, fk: 'p' }],
      'fk',
    );
    expect(d.changes).toEqual([{ field: 'BF-01 · qty', from: 1, to: 3 }]);
    expect(d.note).toBe('Line added: SEAT-9. Line removed: LEG-2');
  });
});
