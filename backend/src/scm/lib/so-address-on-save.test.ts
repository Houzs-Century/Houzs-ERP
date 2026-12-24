import { describe, expect, it } from 'vitest';
import { clearOldTownLines } from './so-address-on-save';
import { fitSoAddress, soInvoiceAddress } from '../../services/autocount-address-fit';

const LOCALITIES: Record<string, Array<{ city: string; state: string }>> = {
  '72200': [{ city: 'Batu Kikir', state: 'Negeri Sembilan' }],
  '51200': [{ city: 'Kuala Lumpur', state: 'Kuala Lumpur' }],
  '10150': [{ city: 'George Town', state: 'Pulau Pinang' }],
};
const sb = (fail = false) => ({
  from: () => {
    let pc = '';
    const q = {
      select: () => q,
      eq: (_col: string, v: string) => { pc = v; return q; },
      limit: () => Promise.resolve(fail ? { data: null, error: { message: 'down' } } : { data: LOCALITIES[pc] ?? [], error: null }),
    };
    return q;
  },
});
const OLD = { address3: '72200 Batu Kikir', address4: 'Negeri Sembilan', postcode: '72200', city: 'Batu Kikir', customer_state: 'Negeri Sembilan' };
const run = async (stored: Record<string, unknown>, updates: Record<string, unknown>, fail = false) => {
  await clearOldTownLines(sb(fail), stored, updates);
  return updates;
};

describe('a new postcode takes the old town out of SO lines 3 and 4', () => {
  it('blanks the old postcode line and the line that only repeats the old state', async () => {
    expect(await run(OLD, { postcode: '77200' })).toEqual({ postcode: '77200', address3: null, address4: null });
  });

  it('works when the form sends lines 3 and 4 back unchanged', async () => {
    expect(await run(OLD, { postcode: '77200', address3: '72200  Batu Kikir ', address4: 'Negeri Sembilan' }))
      .toEqual({ postcode: '77200', address3: null, address4: null });
  });

  it('still knows the old town when the city was corrected in an earlier save', async () => {
    expect(await run({ ...OLD, city: 'Bemban', customer_state: 'Melaka' }, { postcode: '77200' }))
      .toEqual({ postcode: '77200', address3: null, address4: null });
  });

  it('reads another spelling of the state as the state', async () => {
    expect(await run({ address3: '51200 KL', address4: null, postcode: '51200', city: 'Setapak', customer_state: 'Kuala Lumpur' }, { postcode: '81200' }))
      .toEqual({ postcode: '81200', address3: null });
    expect(await run({ address3: '10150 George Town', address4: 'PENANG.', postcode: '10150', city: 'George Town', customer_state: 'Pulau Pinang' }, { postcode: '11900' }))
      .toEqual({ postcode: '11900', address3: null, address4: null });
  });

  it.each([
    ['street and town on one line', { ...OLD, address3: 'Jalan Besar 72200 Batu Kikir' }],
    ['street after the postcode', { ...OLD, address3: '72200 Jalan Besar' }],
    ['no line names the old postcode', { ...OLD, address3: 'JLN 2/149' }],
    ['lines name the new postcode', { ...OLD, address3: '77200 Bemban' }],
  ])('keeps every line: %s', async (_name, stored) => {
    expect(await run(stored, { postcode: '77200' })).toEqual({ postcode: '77200' });
  });

  it('keeps a street line next to the old town line', async () => {
    expect(await run({ ...OLD, address3: 'JLN 2/149', address4: '72200 Batu Kikir' }, { postcode: '77200' }))
      .toEqual({ postcode: '77200', address4: null });
  });

  it('leaves a line this save itself changes', async () => {
    expect(await run(OLD, { postcode: '77200', address3: '72200 Batu Kikir, Blok B' }))
      .toEqual({ postcode: '77200', address3: '72200 Batu Kikir, Blok B' });
  });

  it.each([[{ postcode: '72200' }], [{ postcode: '' }], [{ postcode: null }], [{ city: 'Bemban' }]])('does nothing without a new postcode: %j', async (updates) => {
    expect(await run(OLD, { ...updates })).toEqual(updates);
  });

  it.each([
    ['51200 Kuala Lumpur', 'Wilayah Persekutuan', '51200', 'Kuala Lumpur', 'Kuala Lumpur'],
    ['43500 Semenyih', 'Selangor Darul Ehsan', '43500', 'Semenyih', 'Selangor'],
    ['43500 Semenyih', 'Selangor D.E.', '43500', 'Semenyih', 'Selangor'],
    ['43500 Semenyih', 'Selangor, Malaysia', '43500', 'Semenyih', 'Selangor'],
    ['10150 George Town', 'Penang, Malaysia', '10150', 'George Town', 'Pulau Pinang'],
  ])('the account book does not show the old state again: %s / %s', async (address3, address4, postcode, city, state) => {
    const stored = { address1: '1 Jalan A', address2: 'Taman B', address3, address4, postcode, city, customer_state: state };
    const saved = { ...stored, ...await run(stored, { postcode: '81200', city: 'Johor Bahru', customer_state: 'Johor' }) };
    expect(soInvoiceAddress(saved)).toEqual({ InvAddr1: '1 Jalan A', InvAddr2: 'Taman B', InvAddr3: '81200 Johor Bahru', InvAddr4: 'Johor' });
  });

  const SEMENYIH = { postcode: '43500', city: 'Semenyih', customer_state: 'Selangor' };

  it('keeps a street name that the 40-character split moved to line 3', async () => {
    const stored = { ...fitSoAddress(['No 12, Lorong Perindustrian 5/3 Blok C', 'Taman Perindustrian Seri Murni, Jalan Semenyih, 43500 Semenyih', null, null]), ...SEMENYIH };
    expect(stored).toMatchObject({ address2: 'Taman Perindustrian Seri Murni, Jalan', address3: 'Semenyih, 43500 Semenyih' });
    expect(await run(stored, { postcode: '43000' })).toEqual({ postcode: '43000' });
  });

  it('still clears a line 3 that starts with the old postcode after a full line 2', async () => {
    const stored = { address2: 'Taman Perindustrian Seri Murni, Jalan 12', address3: '43500 Semenyih', address4: 'Selangor', ...SEMENYIH };
    expect(await run(stored, { postcode: '43000' })).toEqual({ postcode: '43000', address3: null, address4: null });
  });

  it.each([
    ['a landmark beside the town', '43500 Semenyih \u8fd1\u5927\u4f2f\u516c\u5e99', 'Selangor', {}],
    ['a note on its own line', '43500 Semenyih', '\u5148\u6253\u7535\u8bdd', { address3: null }],
  ])('keeps Chinese text: %s', async (_name, address3, address4, cleared) => {
    expect(await run({ address3, address4, ...SEMENYIH }, { postcode: '43000' })).toEqual({ postcode: '43000', ...cleared });
  });

  it('uses the stored city and state when the locality list cannot be read', async () => {
    expect(await run(OLD, { postcode: '77200' }, true)).toEqual({ postcode: '77200', address3: null, address4: null });
  });
});
