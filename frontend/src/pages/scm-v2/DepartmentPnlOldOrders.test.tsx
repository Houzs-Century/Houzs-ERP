/* The orders sold before the company's books start (owner 2026-12-30: 「要，开始做」), on the Department
   P&L in Performance; the server half is backend/tests/performanceBooksStart.test.ts. Made-up replies
   in the handler's shape. Pinned:
     • the pages say which orders count, only where the server names the day; Actual never does;
     • a figure of orders says over its lines how many old ones it leaves out and what they would have
       put there; they open on a press, apart from the ones counted, and are still open on the way back
       from one of them;
     • an order is marked as old at the end of its row: asked first, then every figure is read again;
       one left out counts again with no question; a refusal is said;
     • no such button on a figure of the books, nor in a company whose books have no start day. */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import fixture from './DepartmentPnl.fixture.json';
import { ConfirmProvider } from '../../vendor/scm/components/ConfirmDialog';
import type { DeptEntry, DeptLines } from '../../vendor/scm/lib/department-queries';

const { api, notify } = vi.hoisted(() => ({ api: vi.fn(async (_path: string, _init?: RequestInit): Promise<unknown> => null), notify: vi.fn() }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (path: string, init?: RequestInit) => api(path, init) }));
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: (o: unknown) => { notify(o); return Promise.resolve(); } }));
vi.mock('./Reports', () => ({ PnLTab: ({ departmentPicker }: { departmentPicker: ReactNode }) => <section aria-label="The company's P&L">{departmentPicker}</section> }));

import { DepartmentPnlTab } from './DepartmentPnl';

const START = '2026-09-01';
const order = (no: string, day: string, buyer: string, sen: number): DeptEntry => ({
  id: `order:${no}`, month: day.slice(0, 7), day, accountCode: '', accountName: null, ref: null, doc: no, document: { kind: 'SO', id: no, number: no },
  text: buyer, dept: 'exhibition', team: null, sen, source: 'order',
});
const booth: DeptEntry = { ...order('JE-1', '2026-09-10', 'BOOTH', 420_000), id: 'g1', accountCode: '900-B003', accountName: 'BOOTH SET UP', ref: 'JE-1', doc: null, document: null, source: 'ledger' };
const sum = (lines: readonly DeptEntry[]) => lines.reduce((t, l) => t + l.sen, 0);

const server = { old: new Set<string>(), start: START as string | null, refuse: null as string | null };
const ORDERS = [order('SO-1', '2026-09-05', 'BUYER ONE', 1_800_000), order('SO-8', '2026-09-08', 'BUYER EIGHT', 250_000), order('SO-9', '2026-09-09', 'BUYER NINE', 400_000), order('SO-2', '2026-10-12', 'BUYER TWO', 700_000)];
const linesFor = (keys: string): DeptLines => {
  if (!keys.startsWith('order:')) return { lines: [booth], totalSen: booth.sen, releaseEstimate: null, oldOrders: null };
  const [counted, old] = [ORDERS.filter((o) => !server.old.has(o.doc!)), ORDERS.filter((o) => server.old.has(o.doc!))];
  return { lines: counted, totalSen: sum(counted), releaseEstimate: null, oldOrders: server.start === null ? null : { soldBefore: server.start, lines: old, totalSen: sum(old) } };
};
beforeEach(() => {
  Object.assign(server, { old: new Set(['SO-8', 'SO-9']), start: START, refuse: null });
  window.localStorage.clear();
  window.sessionStorage.clear();
  notify.mockClear();
  api.mockReset().mockImplementation(async (path, init) => {
    if (init?.method === 'PUT') {
      if (server.refuse) throw new Error(server.refuse);
      const { docNo, old } = JSON.parse(String(init.body)) as { docNo: string; old: boolean };
      if (old) server.old.add(docNo); else server.old.delete(docNo);
      return { ok: true, docNo, old };
    }
    const q = new URLSearchParams(path.split('?')[1]);
    if (path.startsWith('/acc-events/departments/plan?')) return { ...fixture.plan, showrooms: null };
    if (path.startsWith('/acc-events/departments/lines?')) return linesFor(q.get('keys')!);
    const from = q.get('dbasis') === 'performance' ? server.start : null;
    if (path.startsWith('/acc-events/departments/all?')) return { ...fixture.all, ordersFrom: from };
    if (path.startsWith('/acc-events/departments/dept?')) return { ...fixture[q.get('d') as 'exhibition' | 'ga'], basis: q.get('dbasis'), ordersFrom: from };
    throw new Error(`unexpected ${path}`);
  });
});

const draw = (search: string) => render(
  <MemoryRouter initialEntries={[`/scm/accounting?tab=departments&from=2026-09-01&to=2026-10-31${search}`]}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ConfirmProvider><DepartmentPnlTab /></ConfirmProvider></QueryClientProvider>
  </MemoryRouter>,
);
const EXHIBITION = '&dbasis=performance&dv=exhibition';
const openRow = async (label: string, table = 'Department P&L, Exhibition') => {
  const row = within(await screen.findByRole('table', { name: table })).getAllByText(label)[0]!.closest('tr')!;
  fireEvent.click(within(row).getAllByRole('button').at(-1)!);
  return screen.findByRole('region', { name: new RegExp(`^Lines of .*${label}$`) });
};
const documents = (panel: HTMLElement) => within(panel).queryAllByRole('link').map((a) => a.textContent);
const saves = () => api.mock.calls.flatMap(([path, init]) => (init?.method === 'PUT' ? [[path, JSON.parse(String(init.body))]] : []));
const pagesRead = () => api.mock.calls.filter(([path]) => path.startsWith('/acc-events/departments/dept?')).length;
const LEFT_OUT = '2 old orders not counted, RM 6,500.00: sold before 2026/09/01 and keyed in again after.';

describe('which orders count', () => {
  const SAYS = /Only orders sold from 2026\/09\/01, the day the books start, are counted: an old order keyed in again after it is left out once marked as old/;

  test('said on All and on the department that sells, on orders; nothing in Actual, nor where every order counts', async () => {
    draw('&dbasis=performance');
    expect(await screen.findByText(SAYS)).toBeTruthy();
    cleanup();
    draw(EXHIBITION);
    expect(await screen.findByText(SAYS)).toBeTruthy();
    cleanup();
    draw('&dbasis=actual&dv=ga');
    await screen.findByRole('table', { name: 'Department P&L, G&A' });
    expect(screen.queryByText(SAYS)).toBeNull();
    cleanup();
    server.start = null;
    draw(EXHIBITION);
    await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    expect(screen.queryByText(SAYS)).toBeNull();
  });
});

describe('the old orders a figure leaves out', () => {
  test('over its lines: how many, what they would have put there, and, on a press, the orders themselves, apart from the ones counted', async () => {
    draw(EXHIBITION);
    const panel = await openRow('Bedframe');
    const old = await within(panel).findByRole('region', { name: 'Old orders not counted' });
    expect(old.textContent).toContain(LEFT_OUT);
    expect(documents(panel)).toEqual(['SO-1', 'SO-2']);
    expect(panel.textContent).toContain('2 lines');
    fireEvent.click(within(old).getByRole('button', { name: 'Show' }));
    expect(documents(old)).toEqual(['SO-8', 'SO-9']);
    expect(within(old).getByText('BUYER NINE')).toBeTruthy();
    expect(within(panel).getByText('2 orders counted, RM 25,000.00:')).toBeTruthy();
    expect(documents(panel)).toEqual(['SO-8', 'SO-9', 'SO-1', 'SO-2']);
    fireEvent.click(within(old).getByRole('button', { name: 'Hide' }));
    expect(documents(panel)).toEqual(['SO-1', 'SO-2']);
    expect(within(panel).queryByText(/orders counted/)).toBeNull();
  });

  test('back from one of them, they are open as they were left', async () => {
    draw(EXHIBITION);
    const old = await within(await openRow('Bedframe')).findByRole('region', { name: 'Old orders not counted' });
    fireEvent.click(within(old).getByRole('button', { name: 'Show' }));
    fireEvent.click(within(old).getByRole('link', { name: 'SO-9' }));
    cleanup();
    draw(EXHIBITION);
    expect(await screen.findByRole('link', { name: 'SO-9' })).toBeTruthy();
  });

  test('a figure with none says nothing of them; a figure of the books, and a company whose books have no start day, offer no mark', async () => {
    server.old.clear();
    draw(EXHIBITION);
    const panel = await openRow('Bedframe');
    expect(await within(panel).findByRole('button', { name: 'Mark SO-1 as an old order' })).toBeTruthy();
    expect(within(panel).queryByRole('region', { name: 'Old orders not counted' })).toBeNull();
    const booked = await openRow('BOOTH SET UP');
    await within(booked).findByText('BOOTH');
    expect(within(booked).queryByRole('button', { name: /old order/ })).toBeNull();
    cleanup();
    server.start = null;
    draw(EXHIBITION);
    const every = await openRow('Bedframe');
    expect(await within(every).findByRole('link', { name: 'SO-1' })).toBeTruthy();
    expect(within(every).queryByRole('button', { name: /old order/ })).toBeNull();
  });
});

describe("Finance's mark on an order", () => {
  test('asked first: Cancel changes nothing; yes leaves it out, and the page is read again', async () => {
    draw(EXHIBITION);
    const panel = await openRow('Bedframe');
    const mark = await within(panel).findByRole('button', { name: 'Mark SO-1 as an old order' });
    expect(mark.textContent).toBe('Mark as old');
    fireEvent.click(mark);
    const asked = await screen.findByRole('dialog');
    expect(asked.textContent).toContain('Is SO-1 an old order?');
    expect(asked.textContent).toContain('sold before 2026/09/01 and keyed in again after');
    fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(saves()).toEqual([]);
    const before = pagesRead();
    fireEvent.click(mark);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Yes, leave it out' }));
    await waitFor(() => expect(documents(panel)).toEqual(['SO-2']));
    expect(saves()).toEqual([['/acc-events/departments/old-orders', { docNo: 'SO-1', old: true }]]);
    expect(within(panel).getByText(/^3 old orders not counted, RM 24,500\.00/)).toBeTruthy();
    expect(pagesRead()).toBe(before + 1);
  });

  test('one left out counts again on a press, with no question', async () => {
    server.old = new Set(['SO-9']);
    draw('&dbasis=performance');
    const panel = await openRow('Bedframe', 'Department P&L, all departments');
    const old = await within(panel).findByRole('region', { name: 'Old orders not counted' });
    expect(old.textContent).toContain('1 old order not counted, RM 4,000.00');
    fireEvent.click(within(old).getByRole('button', { name: 'Show' }));
    fireEvent.click(within(old).getByRole('button', { name: 'Count SO-9 again' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(documents(panel)).toEqual(['SO-1', 'SO-8', 'SO-9', 'SO-2']));
    expect(saves()).toEqual([['/acc-events/departments/old-orders', { docNo: 'SO-9', old: false }]]);
    expect(within(panel).queryByRole('region', { name: 'Old orders not counted' })).toBeNull();
  });

  test('a refusal is said, and the lines stay as they are', async () => {
    server.refuse = 'SO-1 could not be changed — try again.';
    draw(EXHIBITION);
    const panel = await openRow('Bedframe');
    fireEvent.click(await within(panel).findByRole('button', { name: 'Mark SO-1 as an old order' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Yes, leave it out' }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Order not changed', body: 'SO-1 could not be changed — try again.', tone: 'error' })));
    expect(documents(panel)).toEqual(['SO-1', 'SO-2']);
    expect(within(panel).getByRole<HTMLButtonElement>('button', { name: 'Mark SO-1 as an old order' }).disabled).toBe(false);
  });
});
