/* The accounts a read bill's lines start with (owner 2026-12-07, 先改科目).
   Pinned: only lines a read or a request filled are asked about, once the
   vendor is known and again when it changes (a typed payee once it settles);
   an answer lands only on lines nobody picked an account for, a line with no
   suggestion keeps its own, and an older answer never overwrites a newer one.
   The server's half is backend/tests/billLineAccounts.test.ts. */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

type Body = { supplierId: string | null; payeeName: string | null; descriptions: Array<string | null> };
const asks: Array<{ path: string; body: Body }> = [];
let answer: (body: Body) => Promise<{ accounts: Array<string | null> }>;
vi.mock('./authed-fetch', () => ({
  authedFetch: vi.fn(async (path: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Body;
    asks.push({ path, body });
    return answer(body);
  }),
}));

import { useLineAccountSuggestions, type AccountVendor } from './line-account-suggest';

type Line = { rid: number; description: string };
type Props = { vendor: AccountVendor | null; lines: Line[] };

function setup(props: Props, openedFilled: number[]) {
  const applied: Array<Record<number, string>> = [];
  const view = renderHook((p: Props) => useLineAccountSuggestions<number>(
    p.vendor, p.lines, (byRid) => applied.push(Object.fromEntries(byRid)), openedFilled,
  ), { initialProps: props });
  return { ...view, applied };
}

const later = () => {
  let settle!: (v: { accounts: Array<string | null> }) => void;
  const promise = new Promise<{ accounts: Array<string | null> }>((r) => { settle = r; });
  return { promise, settle };
};
const run = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const SETTLED = 450;

const READ: Line[] = [{ rid: 1, description: 'SOFA 3 SEATER' }, { rid: 2, description: 'TRANSPORT' }, { rid: 3, description: 'typed by hand' }];

beforeEach(() => {
  vi.useFakeTimers();
  asks.length = 0;
  answer = async (b) => ({ accounts: b.descriptions.map(() => null) });
});
afterEach(() => { vi.useRealTimers(); });

describe('useLineAccountSuggestions', () => {
  test('the read lines are asked about when the form opens; the answer lands on them, and a line with none keeps its own', async () => {
    answer = async () => ({ accounts: ['EXP-GOODS', null] });
    const { applied } = setup({ vendor: { supplierId: 's1', payeeName: null }, lines: READ }, [1, 2]);
    await run();
    expect(asks).toEqual([{ path: '/payment-vouchers/line-accounts', body: { supplierId: 's1', payeeName: null, descriptions: ['SOFA 3 SEATER', 'TRANSPORT'] } }]);
    expect(applied[0]).toEqual({ 1: 'EXP-GOODS' });
  });

  test('no vendor, or a form that takes none, asks nothing; a typed payee is asked about once it settles', async () => {
    setup({ vendor: null, lines: READ }, [1]);
    const { rerender } = setup({ vendor: { supplierId: null, payeeName: '  ' }, lines: READ }, [1]);
    await run(SETTLED);
    expect(asks).toHaveLength(0);
    rerender({ vendor: { supplierId: null, payeeName: 'TN' }, lines: READ });
    await run(100);
    rerender({ vendor: { supplierId: null, payeeName: 'TNB' }, lines: READ });
    await run(SETTLED);
    expect(asks.map((a) => a.body)).toEqual([{ supplierId: null, payeeName: 'TNB', descriptions: ['SOFA 3 SEATER'] }]);
    await run(SETTLED);
    expect(asks).toHaveLength(1);
  });

  test('a line whose account a person picked is not changed by an answer already on its way, nor asked about again', async () => {
    const first = later();
    answer = () => first.promise;
    const { result, rerender, applied } = setup({ vendor: { supplierId: 's1', payeeName: null }, lines: READ }, [1, 2]);
    await run();
    expect(asks).toHaveLength(1);
    act(() => result.current.picked(1));
    await act(async () => { first.settle({ accounts: ['EXP-A', 'EXP-B'] }); await first.promise; });
    expect(applied).toEqual([{ 2: 'EXP-B' }]);

    answer = async () => ({ accounts: ['EXP-C'] });
    rerender({ vendor: { supplierId: 's2', payeeName: null }, lines: READ });
    await run(SETTLED);
    expect(asks).toHaveLength(2);
    expect(asks[1]!.body.descriptions).toEqual(['TRANSPORT']);
  });

  test('a new read decides which lines are asked about, at once; lines typed by hand never are', async () => {
    const { result } = setup({ vendor: { supplierId: 's1', payeeName: null }, lines: READ }, []);
    await run(SETTLED);
    expect(asks).toHaveLength(0);
    act(() => result.current.filled([3]));
    await run();
    expect(asks).toHaveLength(1);
    expect(asks[0]!.body.descriptions).toEqual(['typed by hand']);
  });

  test('an older answer that arrives after a newer one is dropped', async () => {
    const old = later();
    answer = () => old.promise;
    const { rerender, applied } = setup({ vendor: { supplierId: 's1', payeeName: null }, lines: READ }, [1]);
    await run();
    expect(asks).toHaveLength(1);
    answer = async () => ({ accounts: ['EXP-NEW'] });
    rerender({ vendor: { supplierId: 's2', payeeName: null }, lines: READ });
    await run(SETTLED);
    expect(applied).toEqual([{ 1: 'EXP-NEW' }]);
    await act(async () => { old.settle({ accounts: ['EXP-OLD'] }); await old.promise; });
    expect(applied).toEqual([{ 1: 'EXP-NEW' }]);
  });
});
