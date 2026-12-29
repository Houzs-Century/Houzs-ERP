/* The documents of a list that holds only numbers, read as a figure is opened (owner 2026-12-29). */
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';

const { paths, refuse } = vi.hoisted(() => ({ paths: [] as string[], refuse: { on: false } }));
vi.mock('./authed-fetch', () => ({
  authedFetch: async (path: string) => {
    paths.push(path);
    if (refuse.on) throw new Error('timeout');
    const asked = new URLSearchParams(path.split('?')[1]);
    const list = (k: string) => (asked.get(k) ?? '').split(',').filter(Boolean);
    return {
      entries: Object.fromEntries(list('je').map((no) => [no, { doc: `D-${no}`, document: null }])),
      bills: Object.fromEntries(list('bill').map((no) => [no, { kind: 'PI', id: `id-${no}`, number: no }])),
    };
  },
}));
import { useJournalRefs } from './journal-refs';

const read = (je: string[], bills: string[]) => renderHook(() => useJournalRefs(je, bills), {
  wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>,
});
beforeEach(() => { paths.length = 0; refuse.on = false; });

test('nothing named, nothing asked', () => {
  const { result } = read([], []);
  expect(result.current).toEqual({ refs: { entries: {}, bills: {} }, failed: false });
  expect(paths).toEqual([]);
});

test('each number once, 300 a read, one read after another, all in the answer', async () => {
  const je = Array.from({ length: 450 }, (_, i) => `JE-${String(i).padStart(4, '0')}`);
  const { result } = read([...je, 'JE-0001'], ['PI-1', 'PI-2', 'PI-1']);
  await waitFor(() => expect(Object.keys(result.current.refs.entries)).toHaveLength(450));
  expect(paths).toHaveLength(2);
  expect(new URLSearchParams(paths[0]!.split('?')[1]).get('je')!.split(',')).toHaveLength(300);
  expect(new URLSearchParams(paths[1]!.split('?')[1]).get('bill')).toBe('PI-1,PI-2');
  expect(result.current.refs.entries['JE-0449']).toEqual({ doc: 'D-JE-0449', document: null });
  expect(result.current.refs.bills['PI-2']).toEqual({ kind: 'PI', id: 'id-PI-2', number: 'PI-2' });
});

test('a read that fails is told, so the page can say its numbers open nothing', async () => {
  refuse.on = true;
  const { result } = read(['JE-1'], []);
  await waitFor(() => expect(result.current.failed).toBe(true));
  expect(result.current.refs).toEqual({ entries: {}, bills: {} });
});
