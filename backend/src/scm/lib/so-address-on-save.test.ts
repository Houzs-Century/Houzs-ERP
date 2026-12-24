import { describe, expect, it } from 'vitest';
import { clearOldTownLines } from './so-address-on-save';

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

  it('uses the stored city and state when the locality list cannot be read', async () => {
    expect(await run(OLD, { postcode: '77200' }, true)).toEqual({ postcode: '77200', address3: null, address4: null });
  });
});
