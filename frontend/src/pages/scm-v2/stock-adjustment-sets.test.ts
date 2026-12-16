import { describe, expect, it } from 'vitest';
import { applySetValues, insertAfter, joinSet, spreadCodes, nextSetName, setChecks, type SetLine } from './stock-adjustment-sets';

const l = (o: Partial<SetLine>): SetLine => ({ _key: Math.random().toString(36), itemCode: '5119-1NA', itemGroup: 'sofa', qty: 1, giveDs: true, setGroup: 'Set A', variants: { fabricCode: 'CH141-01' }, ...o });

describe('Add stock sofa sets', () => {
  it('names the next free set', () => {
    expect(nextSetName([])).toBe('Set A');
    expect(nextSetName([{ setGroup: 'Set A' }, { setGroup: '' }])).toBe('Set B');
  });
  it('passes a clean set', () => {
    expect(setChecks([l({ itemCode: '5119-1A(LHF)' }), l({ itemCode: '5119-L(RHF)' })])).toEqual({ errors: [], warnings: [] });
  });
  it('refuses a one-line set, a non-sofa line, a missing DS tick and uneven quantities', () => {
    expect(setChecks([l({})]).errors[0]).toMatch(/only one line/);
    expect(setChecks([l({}), l({ itemGroup: 'bedframe' })]).errors.join()).toMatch(/only sofa/);
    expect(setChecks([l({}), l({ giveDs: false })]).errors.join()).toMatch(/DS number/);
    expect(setChecks([l({ qty: 2 }), l({ qty: 1 })]).errors.join()).toMatch(/same Qty/);
  });
  it('warns on mixed models and fabrics', () => {
    const w = setChecks([l({ itemCode: '5119-1NA' }), l({ itemCode: '8069-L', variants: { fabricCode: 'BO315-21' } })]).warnings.join();
    expect(w).toMatch(/mixes models/);
    expect(w).toMatch(/mixes fabrics/);
  });
});

describe('Add stock set values follow the set (owner 2026-12-16, like SO)', () => {
  type L = { _key: string; setGroup: string; variants: Record<string, unknown>; sourceBatchNo: string; storedKey: boolean };
  const v = (key: string, setGroup: string, variants: Record<string, unknown> = {}, sourceBatchNo = ''): L => ({ _key: key, setGroup, variants, sourceBatchNo, storedKey: false });

  it('one edit fills every line of the set and no other', () => {
    const out = applySetValues([v('a', 'Set A'), v('b', 'Set A'), v('c', '', { fabricCode: 'X' })], 'Set A', { variants: { fabricCode: 'PC151-01' } });
    expect(out.map((l) => l.variants.fabricCode)).toEqual(['PC151-01', 'PC151-01', 'X']);
  });

  it('a line that joins a set takes its values; joining an empty set gives it the joiner\'s', () => {
    const lines = [v('a', 'Set A', { fabricCode: 'PC151-01' }, 'HC-PO-1'), v('b', 'Set A', { fabricCode: 'PC151-01' }, 'HC-PO-1'), v('c', '', { fabricCode: 'X' })];
    expect(joinSet(lines, 'c', 'Set A')[2]).toMatchObject({ setGroup: 'Set A', variants: { fabricCode: 'PC151-01' }, sourceBatchNo: 'HC-PO-1' });
    const blank = [v('a', 'Set A'), v('b', 'Set A'), v('c', '', { fabricCode: 'X' })];
    expect(joinSet(blank, 'c', 'Set A').map((l) => l.variants.fabricCode)).toEqual(['X', 'X', 'X']);
  });

  it('lines added after a set row go right after it, in the set, with its values', () => {
    const lines = [v('a', 'Set A', { fabricCode: 'PC151-01' }), v('z', '')];
    const out = insertAfter(lines, 'a', [v('n1', '', {}), v('n2', '', {})]);
    expect(out.map((l) => [l._key, l.setGroup, l.variants.fabricCode])).toEqual([
      ['a', 'Set A', 'PC151-01'], ['n1', 'Set A', 'PC151-01'], ['n2', 'Set A', 'PC151-01'], ['z', '', undefined],
    ]);
    expect(insertAfter([v('p', '')], 'p', [v('n', '', { fabricCode: 'Y' })])[1]).toMatchObject({ setGroup: '', variants: { fabricCode: 'Y' } });
  });
});

describe('ticked SKUs fill a set\'s empty rows before adding lines (owner 2026-12-16)', () => {
  type L = { _key: string; setGroup: string; itemCode: string; variants: Record<string, unknown>; sourceBatchNo: string; storedKey: boolean };
  const r = (key: string, setGroup: string, itemCode = ''): L => ({ _key: key, setGroup, itemCode, variants: {}, sourceBatchNo: '', storedKey: false });
  const fill = (l: L, code: string): L => ({ ...l, itemCode: code });
  const sofa = (code: string) => !code.endsWith('HB');
  const make = (code: string): L => r(`new-${code}`, '', code);
  const view = (ls: L[]) => ls.map((l) => `${l._key}:${l.setGroup}:${l.itemCode}`);

  it('two empty set rows and three ticks: both rows filled, one new line after them', () => {
    const out = spreadCodes([r('p', ''), r('a1', 'Set A', '9028'), r('a2', 'Set A')], 'a1', ['X', 'Y', 'Z'], true, sofa, fill, make);
    expect(view(out)).toEqual(['p::', 'a1:Set A:X', 'a2:Set A:Y', 'new-Z:Set A:Z']);
  });
  it('fewer ticks than empty rows leaves the rest empty; a filled anchor is kept', () => {
    const out = spreadCodes([r('a1', 'Set A', 'OLD'), r('a2', 'Set A'), r('a3', 'Set A')], 'a1', ['X'], false, sofa, fill, make);
    expect(view(out)).toEqual(['a1:Set A:OLD', 'a2:Set A:X', 'a3:Set A:']);
  });
  it('a plain row fills only itself, never another empty plain row', () => {
    const out = spreadCodes([r('p1', ''), r('p2', '')], 'p1', ['X', 'Y'], true, sofa, fill, make);
    expect(view(out)).toEqual(['p1::X', 'new-Y::Y', 'p2::']);
  });
  it('a non-sofa pick on a set row never joins the set: it goes after the set as a plain line', () => {
    const out = spreadCodes([r('a1', 'Set A'), r('a2', 'Set A', 'S1'), r('z', '')], 'a1', ['X-HB', 'Y', 'Z'], true, sofa, fill, make);
    expect(view(out)).toEqual(['a1:Set A:Y', 'new-Z:Set A:Z', 'a2:Set A:S1', 'new-X-HB::X-HB', 'z::']);
  });
  it('only non-sofa picks on an empty set row: the typed search text is cleared, not left as a fake SKU', () => {
    const out = spreadCodes([r('a1', 'Set A', '9028'), r('a2', 'Set A')], 'a1', ['X-HB'], true, sofa, fill, make);
    expect(view(out)).toEqual(['a1:Set A:', 'a2:Set A:', 'new-X-HB::X-HB']);
  });
});
