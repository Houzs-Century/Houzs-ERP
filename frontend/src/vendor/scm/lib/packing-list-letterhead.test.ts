/* The packing list head names the companies on the sheet (owner 2026-12-01). */
import { describe, expect, test } from 'vitest';
import { sheetBrands, sheetCompanyCodes, type SheetBrand } from './packing-list-letterhead';

const logo = (key: string) => ({ key, dataUrl: 'data:image/png;base64,', format: 'PNG' as const, width: 10, height: 4 });
const HOUZS: SheetBrand = { code: 'HOUZS', name: 'Houzs Century Sdn Bhd', logo: logo('h') };
const T2990: SheetBrand = { code: '2990', name: '2990 HOME SDN. BHD.', logo: logo('t') };
const letterheads = new Map([['HOUZS', HOUZS], ['2990', T2990]]);

describe('sheetCompanyCodes', () => {
  test('distinct, Houzs first, blanks ignored', () => {
    expect(sheetCompanyCodes([{ company_code: '2990' }, { company_code: 'HOUZS' }, { company_code: null }, { company_code: '2990' }]))
      .toEqual(['HOUZS', '2990']);
    expect(sheetCompanyCodes([{ company_code: null }])).toEqual([]);
  });
});

describe('sheetBrands', () => {
  test('a one-company sheet prints that company, even when the active company is the other one', () => {
    expect(sheetBrands(['2990'], letterheads, HOUZS)).toEqual([T2990]);
    expect(sheetBrands(['HOUZS'], letterheads, T2990)).toEqual([HOUZS]);
  });

  test('a mixed sheet prints both, Houzs first', () => {
    expect(sheetBrands(sheetCompanyCodes([{ company_code: '2990' }, { company_code: 'HOUZS' }]), letterheads, HOUZS)).toEqual([HOUZS, T2990]);
  });

  test('an unread letterhead: the active head for the active company, else its default name with no logo', () => {
    expect(sheetBrands(['HOUZS', '2990'], new Map(), HOUZS)).toEqual([HOUZS, { code: '2990', name: "2990's Home", logo: null }]);
  });

  test('no company known prints the active head', () => {
    expect(sheetBrands([], letterheads, T2990)).toEqual([T2990]);
  });
});
