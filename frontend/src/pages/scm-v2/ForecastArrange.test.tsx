/* The Forecast P&L's lines and groups dragged by their names (owner 2026-12-28: 「我希望在这边就可以自己拖了，这样我就不需要
   去layout托了」), on a made-up server that keeps the layout. Pinned:
     • a line into another group, a whole group beside another, in Actual and in Performance, on All departments and on one,
       a supplier's rebate too: there at once, every figure and total as it was but the groups', held until Save, all in one;
     • into another block (owner 2026-12-29: 「PNL 大组拖着大组分类可以做了」): both totals and the gross profit follow, the net
       profit does not change; what is typed on a line that takes from its new block is still its own amount;
     • no figure of the forecast is read again, what is typed and not saved stays, and the lines with no figure stay shown;
     • the last move undone, or none of them saved: exactly the layout there was; the bar closes;
     • leaving asks about the figures typed and the rows moved together (the same day: 「拖了后，离开前会问要不要保存下来」);
     • a save refused leaves the rows as moved and says why; a move that no longer can be made says so and is let go;
     • what somebody else changed meanwhile is kept; a layout read with the forecast later than this browser's own is the one
       shown;
     • the mark says where it lands, goes when the row leaves the table, and a mouse let go as it reaches a row still drops;
     • what is held is no text for a box; what cannot be moved, a sorted table, one with Layout open over it, and someone who
       may not arrange have no grip, and a phone, where nothing is dragged, does not speak of it;
     • near the top or the foot of the window, or of a list that scrolls by itself, it scrolls.
   Which place is which is reports/layoutDrop.test.ts; the layout's arithmetic vendor/scm/lib/report-layout.test.ts. */
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { DialogProvider } from '../../hooks/useDialog';
import { confirmLeaving, leaveGuardActive, setLeaveGuardAsker, type Unsaved } from '../../lib/leaveGuard';
import { ConfirmProvider } from '../../vendor/scm/components/ConfirmDialog';
import type { ForecastActualDepartmentsResponse, ForecastDepartmentsResponse, ForecastFairsResponse, ForecastResponse } from '../../vendor/scm/lib/forecast-queries';
import type { Layout, LayoutItem } from '../../vendor/scm/lib/report-layout';

const fetched = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => fetched(...a) }));
const notify = vi.fn();
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: (o: unknown) => notify(o) }));
vi.mock('./useForecastCompare', () => ({
  useForecastCompare: () => ({
    on: false, setOn: () => {}, offered: false, shows: false, past: [], forecasts: new Map(), views: {}, says: () => null, revenue: new Map(), current: null,
    others: () => ({}), teams: () => null, newOrders: () => null, waiting: false, problem: null,
  }),
}));
vi.mock('../../lib/activeCompany', async (importOriginal) => ({ ...(await importOriginal<object>()), getActiveCompanyId: () => 1 }));
const auth = { arrange: true };
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null, can: (p: string) => p !== 'scm.payment_voucher.post' || auth.arrange, pageAccess: () => 'full' }) }));

import { scrollWhileDragging } from './dragScroll';
import { ForecastPnl } from './ForecastPnl';
import { figures, row, rowIds } from './forecastTable.testutil';
import { HEIGHT, TOP, bar, carried, closeBar, doNotSave, drag, draggable, drop, inTheWindow, lift, mark, mouse, nameOf, nothingHeld, pressSave, saveMoves, settled, shape, undoLast } from './reports/dragRows.testutil';
import { useForecastLayout } from './reports/useLayoutMoves';

const REBATE = 'rebate:400-R001:sponsor';
const MONTHS: ForecastResponse['months'] = {
  '2026-12': {
    '500-0003': { amtSen: 10_000_000 }, '599-0001': { amtSen: 50_000 }, '900-S001': { amtSen: 1_000_000 }, '900-S002': { amtSen: 200_000 },
    '900-U001': { amtSen: 300_000 }, '900-A001': { amtSen: 400_000 }, '900-W001': { amtSen: 7_000 },
  },
};
const placed = (...codes: string[]): LayoutItem[] => codes.map((code) => ({ kind: 'account', code }));
const TREE: Layout = {
  version: 1,
  blocks: {
    tradingIncome: placed('500-0003'), costOfSales: [], taxation: [], otherIncome: [{ kind: 'category', id: 'extras', label: 'Extras', children: placed('599-0001') }],
    expenses: [
      { kind: 'category', id: 'pay', label: 'Pay', children: placed('900-S001', '900-S002') },
      { kind: 'category', id: 'office', label: 'Office', children: placed('900-U001', '900-A001', '900-Z001') },
    ],
  },
};
const FORECAST: ForecastResponse = {
  months: MONTHS, sellsAtFairs: true, layout: { stored: true, asOf: '2026-12-15T01:00:00Z', blocks: TREE.blocks },
  accounts: [
    { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
    { code: '599-0001', name: 'RENT RECEIVED', section: 'OTHER INCOMES', type: 'INCOME' },
    ...([['900-S001', 'SALARY'], ['900-S002', 'OVERTIME'], ['900-U001', 'UTILITIES'], ['900-A001', 'ADVERT'], ['900-W001', 'WATER'], ['900-Z001', 'ZOO']] as const)
      .map(([code, name]) => ({ code, name, section: 'EXPENSES', type: 'EXPENSE' })),
  ],
};
const COLUMNS = [{ key: 'exhibition', label: 'Exhibition' }, { key: 'ga', label: 'G&A' }];
const HOMES = { '500-0003': 'exhibition', '599-0001': 'exhibition', '900-S001': 'ga', '900-S002': 'ga', '900-U001': 'ga', '900-A001': 'ga', '900-W001': 'ga', '900-Z001': 'ga' };
const LINES = { '900-S001': { ga: 1_000_000 }, '900-S002': { ga: 200_000 }, '900-U001': { ga: 300_000 }, '900-A001': { ga: 400_000 }, '599-0001': { exhibition: 50_000 } };
const AVERAGED = ['2026-09', '2026-10', '2026-11'];
const ACTUAL: ForecastActualDepartmentsResponse = { departments: { months: AVERAGED, columns: COLUMNS, selling: 'exhibition', lines: {}, homes: HOMES, between: [], service: [], places: null } };
const PERFORMANCE: ForecastDepartmentsResponse = {
  departments: {
    months: AVERAGED, columns: COLUMNS, selling: 'exhibition', setupDismantle: null, lines: LINES, homes: HOMES, figures: [], between: [], salesShares: {}, places: null,
    rebates: [{
      supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1000, salesTiers: [], sponsorOnBp: 10_000, salesOnBp: 0, costBp: 10_000, displayBp: 0,
      lines: [{ id: REBATE, label: 'Supplier rebate (estimate)', kind: 'sponsor' }],
    }],
  },
};
const FAIRS: ForecastFairsResponse = {
  from: '2026-12', to: '2027-11', sellsAtFairs: true, standIns: { sales: ['500-0003'] },
  months: [{ month: '2026-12', events: 1, estimated: 0, amounts: { sales: 10_000_000, cogs_matt_sofa: 4_000_000 } }],
};

const server = { tree: TREE, at: '', puts: [] as Layout[], refuse: null as Error | null, gate: null as Promise<void> | null };
const LAYOUT_PATH = '/accounting/reports/layout?report=pnl';
let asked: string[];
const saveOnServer = (tree: Layout) => { server.tree = tree; server.at = `2026-12-15T04:00:${String(10 + server.puts.length)}Z`; };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-15T04:00:00Z'));
  Object.assign(server, { tree: TREE, at: '2026-12-01T00:00:00Z', puts: [], refuse: null, gate: null });
  auth.arrange = true;
  asked = [];
  window.localStorage.clear();
  nothingHeld();
  notify.mockClear();
  fetched.mockReset();
  fetched.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    asked.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === LAYOUT_PATH && init?.method === 'PUT') {
      await server.gate;
      if (server.refuse) throw server.refuse;
      const { layout } = JSON.parse(init.body!) as { layout: Layout };
      server.puts.push(layout);
      saveOnServer(layout);
      return { ok: true, stored: true, layout, updatedAt: server.at, updatedBy: 'Tester' };
    }
    if (path === LAYOUT_PATH) return { report: 'pnl', blocks: [], stored: true, updatedAt: server.at, updatedBy: 'Tester', layout: server.tree, companies: [], accounts: [] };
    if (path === '/accounting/forecast') return FORECAST;
    if (path === '/accounting/forecast/actual-departments') return ACTUAL;
    if (path === '/accounting/forecast/departments') return PERFORMANCE;
    if (path === '/accounting/forecast/performance') return { months: {} };
    if (path.startsWith('/accounting/forecast/fairs?')) return FAIRS;
    throw new Error(`unexpected read ${path}`);
  });
  const putBack = inTheWindow();
  return () => { putBack(); vi.useRealTimers(); };
});

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
const open = async (search = '') => {
  render(
    <MemoryRouter initialEntries={[`/scm/forecast${search}`]}>
      <QueryClientProvider client={newClient()}><DialogProvider><ConfirmProvider><ForecastPnl /></ConfirmProvider></DialogProvider></QueryClientProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('table', { name: /^Forecast P&L/ });
  await waitFor(() => expect(row('acc:900-S001')).not.toBeNull());
};
const boxOf = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const typeIn = (name: string, value: string) => { act(() => boxOf(name).focus()); fireEvent.change(boxOf(name), { target: { value } }); fireEvent.blur(boxOf(name)); };
const inExpenses = () => rowIds().filter((id) => id.includes('expenses') || id.startsWith('acc:9'));
const saved = () => server.puts.map((l) => shape(l.blocks.expenses!));
const notified = () => notify.mock.calls.map(([o]) => o as { title: string; body: string });
const BEFORE = [
  'expenses', 'expenses:pay', 'acc:900-S001', 'acc:900-S002', 'total:expenses:pay', 'expenses:office', 'acc:900-U001', 'acc:900-A001', 'total:expenses:office',
  'expenses:unassigned', 'acc:900-W001', 'total:expenses',
];

describe('a row dragged on the table', () => {
  test('a line goes into another group at once and is held there: its figure and the totals as they were, the groups counting it; one save, and the forecast not read again', async () => {
    await open();
    expect(inExpenses()).toEqual(BEFORE);
    const kept = ['acc:900-S002', 'total:expenses', 'net'].map((id) => figures(id));
    await drag('acc:900-S002', 'acc:900-U001', 0.2);
    const there = [
      'expenses', 'expenses:pay', 'acc:900-S001', 'expenses:office', 'acc:900-S002', 'acc:900-U001', 'acc:900-A001', 'total:expenses:office',
      'expenses:unassigned', 'acc:900-W001', 'total:expenses',
    ];
    expect(inExpenses()).toEqual(there);
    expect(['acc:900-S002', 'total:expenses', 'net'].map((id) => figures(id))).toEqual(kept);
    expect(figures('total:expenses:office')).toEqual(['9,000.00']);
    expect([bar(), server.puts]).toEqual(['OVERTIME moved, not saved yet.', []]);
    await saveMoves();
    expect(saved()).toEqual([[{ pay: ['900-S001'] }, { office: ['900-S002', '900-U001', '900-A001', '900-Z001'] }]]);
    expect(server.puts[0]!.blocks.otherIncome).toEqual(TREE.blocks.otherIncome);
    expect(asked.filter((a) => a === 'GET /accounting/forecast')).toHaveLength(1);
    expect(asked.filter((a) => a.includes('layout'))).toEqual([`GET ${LAYOUT_PATH}`, `PUT ${LAYOUT_PATH}`]);
    expect([bar(), inExpenses()]).toEqual(['Saved for every company and the Department P&L.', there]);
  });

  test('a whole group goes beside another with all it holds; the last move undone, then none saved, it is exactly the layout there was', async () => {
    await open();
    await drag('expenses:office', 'expenses:pay', 0.3);
    expect(inExpenses()).toEqual(['expenses', ...BEFORE.slice(5, 9), ...BEFORE.slice(1, 5), ...BEFORE.slice(9)]);
    expect(bar()).toBe('Office moved, not saved yet.');
    await drag('acc:900-W001', 'expenses:pay', 0.5);
    expect(inExpenses().slice(5, 10)).toEqual(['expenses:pay', 'acc:900-W001', 'acc:900-S001', 'acc:900-S002', 'total:expenses:pay']);
    expect(inExpenses()).not.toContain('expenses:unassigned');
    expect(bar()).toBe('2 moves not saved yet, the last WATER.');
    await undoLast();
    expect(bar()).toBe('Office moved, not saved yet.');
    expect(inExpenses()).toContain('expenses:unassigned');
    await doNotSave();
    expect([bar(), inExpenses(), leaveGuardActive()]).toEqual([null, BEFORE, false]);
    expect([server.puts, server.tree]).toEqual([[], TREE]);
  });

  test('two moves are one save, in the order they were made; dragged back and saved, it is exactly the layout there was', async () => {
    await open();
    await drag('expenses:office', 'expenses:pay', 0.3);
    await drag('acc:900-W001', 'expenses:pay', 0.5);
    await saveMoves();
    expect(saved()).toEqual([[{ office: ['900-U001', '900-A001', '900-Z001'] }, { pay: ['900-W001', '900-S001', '900-S002'] }]]);
    await drag('expenses:pay', 'expenses:office', 0.3);
    await drag('acc:900-W001', 'total:expenses', 0.2);
    await saveMoves();
    expect(inExpenses()).toEqual(BEFORE.filter((id) => id !== 'expenses:unassigned'));
    expect(saved()[1]).toEqual([{ pay: ['900-S001', '900-S002'] }, { office: ['900-U001', '900-A001', '900-Z001'] }, '900-W001']);
  });

  test('in Performance, on All departments and on one: a rebate into a group, a line out to Unassigned; every total as it was', async () => {
    await open('?fbasis=performance');
    const totals = () => ['total:otherIncome', 'total:expenses', 'net'].map((id) => figures(id));
    const kept = totals();
    await drag(`fig:${REBATE}`, 'acc:599-0001', 0.8);
    expect(rowIds().filter((id) => /otherIncome|599|fig:/.test(id))).toEqual(['otherIncome', 'otherIncome:extras', 'acc:599-0001', `fig:${REBATE}`, 'total:otherIncome:extras', 'total:otherIncome']);
    fireEvent.click(screen.getByRole('button', { name: 'G&A' }));
    expect(screen.getByRole('table', { name: 'Forecast P&L, Performance, G&A' })).toBeTruthy();
    await drag('acc:900-S002', 'expenses:pay', 0.1);
    fireEvent.click(screen.getByRole('button', { name: 'All departments' }));
    expect(inExpenses().slice(0, 4)).toEqual(['expenses', 'acc:900-S002', 'expenses:pay', 'acc:900-S001']);
    expect(totals()).toEqual(kept);
    await saveMoves();
    expect(shape(server.puts[0]!.blocks.otherIncome!)).toEqual([{ extras: ['599-0001', REBATE] }]);
    expect(saved()).toEqual([['900-S002', { pay: ['900-S001'] }, { office: ['900-U001', '900-A001', '900-Z001'] }]]);
  });

  test('from Actual to Performance and back what is moved stays held', async () => {
    await open();
    await drag('acc:900-S002', 'acc:900-U001', 0.2);
    const held = inExpenses();
    const view = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Forecast view' })).getByRole('button', { name }));
    view('Performance');
    await screen.findByRole('table', { name: /^Forecast P&L, Performance/ });
    expect(inExpenses().slice(0, 5)).toEqual(held.slice(0, 5));
    view('Actual');
    expect([inExpenses(), bar()]).toEqual([held, 'OVERTIME moved, not saved yet.']);
    expect(asked.filter((a) => a.startsWith('PUT'))).toEqual([]);
  });

  test('what is typed and not saved stays, and so do the lines with no figure once shown', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Empty lines' }));
    typeIn('2026-12 900-U001 amount', '4500');
    await drag('acc:900-Z001', 'acc:900-S001', 0.8);
    expect(boxOf('2026-12 900-U001 amount').value).toBe('4,500.00');
    expect(inExpenses().slice(1, 6)).toEqual(['expenses:pay', 'acc:900-S001', 'acc:900-Z001', 'acc:900-S002', 'total:expenses:pay']);
    expect(asked.filter((a) => a.startsWith('PUT'))).toEqual([]);
    await saveMoves();
    expect(boxOf('2026-12 900-U001 amount').value).toBe('4,500.00');
    expect(asked.filter((a) => a.startsWith('PUT'))).toEqual([`PUT ${LAYOUT_PATH}`]);
  });

  test('saved, the bar goes when it is closed, and the layout stays as moved', async () => {
    await open();
    await drag('acc:900-S002', 'acc:900-U001', 0.2);
    await saveMoves();
    await closeBar();
    expect(bar()).toBeNull();
    expect(inExpenses()[4]).toBe('acc:900-S002');
  });
});

describe('from block to block', () => {
  const inIncome = () => rowIds().slice(rowIds().indexOf('otherIncome'), rowIds().indexOf('total:otherIncome') + 1);

  test('a cost among the income takes from it: both totals follow, the profits stay; what is typed on it is still its amount', async () => {
    await open();
    const kept = [figures('gross'), figures('net')];
    await drag('acc:900-S002', 'acc:599-0001', 0.8);
    expect(inIncome()).toEqual(['otherIncome', 'otherIncome:extras', 'acc:599-0001', 'acc:900-S002', 'total:otherIncome:extras', 'total:otherIncome']);
    expect([boxOf('2026-12 900-S002 amount').value, figures('total:otherIncome'), figures('total:expenses')]).toEqual(['(2,000.00)', ['(1,500.00)'], ['17,070.00']]);
    expect([figures('gross'), figures('net')]).toEqual(kept);
    typeIn('2026-12 900-S002 amount', '2500');
    expect([boxOf('2026-12 900-S002 amount').value, figures('total:otherIncome'), figures('net')]).toEqual(['(2,500.00)', ['(2,000.00)'], ['80,930.00']]);
    await saveMoves();
    expect(shape(server.tree.blocks.otherIncome!)).toEqual([{ extras: ['599-0001', '900-S002'] }]);
    expect(saved()).toEqual([[{ pay: ['900-S001'] }, { office: ['900-U001', '900-A001', '900-Z001'] }]]);
  });

  test('a group under Cost of sales, in Performance too: the gross profit follows, the net profit stays', async () => {
    await open('?fbasis=performance');
    const net = figures('net');
    expect(figures('gross')).toEqual(['60,000.00']);
    await drag('expenses:pay', 'costOfSales', 0.5);
    expect(rowIds().slice(rowIds().indexOf('costOfSales'), rowIds().indexOf('gross') + 1)).toEqual(expect.arrayContaining(['costOfSales:pay', 'acc:900-S001', 'acc:900-S002', 'total:costOfSales:pay']));
    expect([figures('total:costOfSales:pay'), figures('total:costOfSales'), figures('gross'), figures('net')]).toEqual([['12,000.00'], ['52,000.00'], ['48,000.00'], net]);
    await saveMoves();
    expect([shape(server.tree.blocks.costOfSales!), saved()]).toEqual([[{ pay: ['900-S001', '900-S002'] }], [[{ office: ['900-U001', '900-A001', '900-Z001'] }]]]);
  });

  test('a whole block into another is a group there; the block it left stays to take it back, and then there is nothing to save', async () => {
    await open();
    const was = rowIds();
    await drag('otherIncome', 'expenses', 0.5);
    expect(inExpenses().slice(0, 4)).toEqual(['expenses', 'expenses:block:otherIncome', 'expenses:extras', 'expenses:pay']);
    expect([figures('total:otherIncome'), figures('total:expenses'), figures('net')]).toEqual([[''], ['18,570.00'], ['81,430.00']]);
    await drag('expenses:block:otherIncome', 'otherIncome', 0.5);
    expect([rowIds(), bar(), leaveGuardActive()]).toEqual([was, null, false]);
  });
});

describe('leaving the page', () => {
  const answering = (answer: 'save' | 'discard' | 'stay') => { const ask = vi.fn(async (_unsaved: Unsaved) => answer); setLeaveGuardAsker(ask); return ask; };
  const leave = async (): Promise<boolean> => { let left = false; await act(async () => { left = await confirmLeaving(); }); return left; };

  test('rows moved only: it can save them and leave', async () => {
    await open();
    await drag('acc:900-S002', 'acc:900-U001', 0.2);
    const ask = answering('save');
    expect(await leave()).toBe(true);
    expect(ask).toHaveBeenCalledWith({ typed: false, moved: true });
    expect([saved(), leaveGuardActive()]).toEqual([[[{ pay: ['900-S001'] }, { office: ['900-S002', '900-U001', '900-A001', '900-Z001'] }]], false]);
  });

  test('figures typed as well: it says both; to stay, both are still there', async () => {
    await open();
    typeIn('2026-12 900-U001 amount', '4500');
    await drag('acc:900-S002', 'acc:900-U001', 0.2);
    const ask = answering('stay');
    expect(await leave()).toBe(false);
    expect(ask).toHaveBeenCalledWith({ typed: true, moved: true });
    expect([boxOf('2026-12 900-U001 amount').value, inExpenses()[4], bar()]).toEqual(['4,500.00', 'acc:900-S002', 'OVERTIME moved, not saved yet.']);
    expect(asked.filter((a) => a.startsWith('PUT'))).toEqual([]);
  });

  test('the rows moved saved, the figures typed still ask; neither, it does not', async () => {
    await open();
    typeIn('2026-12 900-U001 amount', '4500');
    await drag('acc:900-S002', 'acc:900-U001', 0.2);
    await saveMoves();
    const ask = answering('stay');
    expect(await leave()).toBe(false);
    expect(ask).toHaveBeenLastCalledWith({ typed: true, moved: false });
    typeIn('2026-12 900-U001 amount', '3000');
    expect(leaveGuardActive()).toBe(false);
  });
});

describe('the save', () => {
  test('refused: the rows stay as moved and the pop-up says why; pressed again it goes through', async () => {
    await open();
    server.refuse = new Error('Not allowed.');
    await drag('acc:900-S002', 'acc:900-U001', 0.2);
    const held = inExpenses();
    await saveMoves();
    expect([inExpenses(), bar(), server.puts]).toEqual([held, 'OVERTIME moved, not saved yet.', []]);
    expect(notified()).toEqual([expect.objectContaining({ title: 'The move was not saved', body: 'Not allowed.' })]);
    server.refuse = null;
    await saveMoves();
    expect([inExpenses(), bar(), server.puts.length]).toEqual([held, 'Saved for every company and the Department P&L.', 1]);
  });

  test('what somebody else changed since the page was opened, or since the last save, is kept and shown', async () => {
    await open();
    const changed = (expenses: LayoutItem[]) => saveOnServer({ version: 1, blocks: { ...server.tree.blocks, otherIncome: placed('599-0001'), expenses } });
    changed([...placed('900-W001'), ...TREE.blocks.expenses!]);
    await drag('acc:900-S002', 'acc:900-U001', 0.2);
    await saveMoves();
    expect(saved()).toEqual([['900-W001', { pay: ['900-S001'] }, { office: ['900-S002', '900-U001', '900-A001', '900-Z001'] }]]);
    expect(server.puts[0]!.blocks.otherIncome).toEqual(placed('599-0001'));
    expect(inExpenses().slice(0, 3)).toEqual(['expenses', 'acc:900-W001', 'expenses:pay']);
    expect(rowIds()).not.toContain('otherIncome:extras');
    changed([{ kind: 'category', id: 'cars', label: 'Cars', children: placed('900-W001') }, ...server.tree.blocks.expenses!.slice(1)]);
    await drag('acc:900-A001', 'acc:900-S001', 0.2);
    await saveMoves();
    expect(saved()[1]).toEqual([{ cars: ['900-W001'] }, { pay: ['900-A001', '900-S001'] }, { office: ['900-S002', '900-U001', '900-Z001'] }]);
    expect(inExpenses().slice(0, 4)).toEqual(['expenses', 'expenses:cars', 'acc:900-W001', 'expenses:pay']);
  });

  test('where the place it was dropped at is gone, it says so, lets that move go and shows the layout as it is saved', async () => {
    await open();
    saveOnServer({ version: 1, blocks: { ...TREE.blocks, expenses: [TREE.blocks.expenses![1]!] } });
    await drag('acc:900-W001', 'expenses:pay', 0.1);
    await saveMoves();
    expect(server.puts).toEqual([]);
    expect(notified()).toEqual([expect.objectContaining({ title: 'The move was not saved', body: expect.stringMatching(/^The layout was changed since this page read it\./) })]);
    expect(inExpenses()).toEqual(['expenses', 'expenses:office', 'acc:900-U001', 'acc:900-A001', 'total:expenses:office', 'expenses:unassigned', 'acc:900-S001', 'acc:900-S002', 'acc:900-W001',
      'total:expenses:unassigned', 'total:expenses']);
    expect([bar(), leaveGuardActive()]).toEqual([null, false]);
  });

  test('a row dragged while the others are being saved stays as moved, held for the next save', async () => {
    await open();
    let release = () => {};
    server.gate = new Promise((done) => { release = done; });
    await drag('acc:900-S002', 'acc:900-U001', 0.2);
    await pressSave();
    expect(bar()).toBe('Saving where the rows stand…');
    await drag('acc:900-W001', 'acc:900-S002', 0.2);
    const both = inExpenses();
    expect(both.slice(3, 6)).toEqual(['expenses:office', 'acc:900-W001', 'acc:900-S002']);
    await act(async () => { release(); });
    await settled();
    expect([bar(), inExpenses(), saved()]).toEqual(['WATER moved, not saved yet.', both, [[{ pay: ['900-S001'] }, { office: ['900-S002', '900-U001', '900-A001', '900-Z001'] }]]]);
    await saveMoves();
    expect([inExpenses(), saved()[1]]).toEqual([both, [{ pay: ['900-S001'] }, { office: ['900-W001', '900-S002', '900-U001', '900-A001', '900-Z001'] }]]);
  });

  test("the later of the forecast's layout and this browser's own is shown: a reset by somebody else wins once the forecast is read again", async () => {
    const client = newClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result, rerender } = renderHook(({ read }) => useForecastLayout(read), { wrapper, initialProps: { read: FORECAST.layout } });
    act(() => result.current.move({ block: 'expenses', item: { kind: 'account', code: '900-S002' }, to: { kind: 'end' } }, 'OVERTIME'));
    await act(() => result.current.save());
    expect(shape(result.current.layout.blocks.expenses!).at(-1)).toBe('900-S002');
    rerender({ read: { ...FORECAST.layout, asOf: '2026-12-15T03:59:00Z' } });
    expect(shape(result.current.layout.blocks.expenses!).at(-1)).toBe('900-S002');
    rerender({ read: { ...FORECAST.layout, asOf: '2026-12-15T05:00:00Z' } });
    expect(result.current.layout.blocks).toEqual(TREE.blocks);
  });

  test('what the server lays on the layout is read when it is next opened, not now; the forecast itself is not', async () => {
    const client = newClient();
    const reads = [['report-pnl', '2026-12-01', '2026-12-31'], ['acc-events', 'departments', 'x'], ['forecast-pnl']];
    for (const key of reads) client.setQueryData(key, {});
    const { result } = renderHook(() => useForecastLayout(FORECAST.layout), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    act(() => result.current.move({ block: 'expenses', item: { kind: 'account', code: '900-S002' }, to: 'unassigned' }, 'OVERTIME'));
    expect(reads.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([false, false, false]);
    await act(() => result.current.save());
    expect(reads.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, true, false]);
    expect(asked).toEqual([`GET ${LAYOUT_PATH}`, `PUT ${LAYOUT_PATH}`]);
  });
});

describe('while a row is held', () => {
  test('the mark is where it would land, as deep as it would stand, and round the row it goes into; gone off the table and once let go', async () => {
    await open();
    expect(mark()).toBeNull();
    lift('acc:900-W001');
    expect(row('acc:900-W001').dataset.held).toBe('');
    const at = (over: string, part: number) => { mouse('dragOver', nameOf(over), part); const m = mark(); return m && [m.dataset.mark, m.style.left, m.style.top, m.style.width, m.style.height]; };
    expect(at('acc:900-U001', 0.2)).toEqual(['above', '52px', '300px', '848px', '']);
    expect(at('acc:900-U001', 0.8)).toEqual(['below', '52px', '340px', '848px', '']);
    expect(at('expenses:office', 0.1)).toEqual(['above', '34px', '300px', '866px', '']);
    fireEvent.click(screen.getByRole('button', { name: 'Close Office' }));
    expect(at('expenses:office', 0.5)).toEqual(['on', '0px', '300px', '900px', '40px']);
    expect(at('net', 0.5)).toBeNull();
    expect(at('acc:599-0001', 0.2)).toEqual(['above', '52px', '300px', '848px', '']);
    expect(at('acc:900-S001', 0.2)?.[0]).toBe('above');
    mouse('dragOver', document.body);
    expect(mark()).toBeNull();
    at('acc:900-S001', 0.2);
    fireEvent.dragEnd(nameOf('acc:900-W001'));
    expect(mark()).toBeNull();
    expect(row('acc:900-W001').dataset.held).toBeUndefined();
    expect(at('acc:900-S001', 0.2)).toBeNull();
    await drop('acc:900-S001', 0.2);
    expect(server.puts).toEqual([]);
  });

  test('let go as the mouse reaches a row, before it moves on it, it still drops there', async () => {
    await open();
    lift('acc:900-S002');
    expect(mouse('dragEnter', nameOf('acc:900-U001'), 0.2)).toBe(true);
    await drop('acc:900-U001', 0.2);
    expect(inExpenses()[4]).toBe('acc:900-S002');
  });

  test('let go where it has no place, nothing is saved; what is held is no text a box could take', async () => {
    await open();
    carried.setData.mockClear();
    lift('acc:900-S002');
    expect(carried.setData.mock.calls).toEqual([['application/x-houzs-row', 'acc:900-S002']]);
    for (const over of ['gross', 'net', 'acc:900-S002']) {
      expect(mouse('dragOver', nameOf(over), 0.2)).toBe(false);
      await drop(over, 0.2);
    }
    expect(inExpenses()).toEqual(BEFORE);
    expect(asked.filter((a) => a.includes('layout'))).toEqual([]);
  });

  test('something else dragged over the table, a file or a word, is left alone', async () => {
    await open();
    expect(mouse('dragOver', nameOf('acc:900-S002'))).toBe(false);
    fireEvent.dragStart(row('acc:900-S002').querySelector('input')!, { dataTransfer: carried });
    expect(mouse('dragOver', nameOf('acc:900-U001'))).toBe(false);
    expect(mark()).toBeNull();
  });
});

describe('what can be dragged', () => {
  const HINT = /^Drag a line, a group or a whole block by its name to where it should stand: the totals follow, the net profit stays\. Nothing is saved until you press Save, then for /;
  const MOVE = ['tradingIncome', 'acc:500-0003', 'otherIncome', 'otherIncome:extras', 'acc:599-0001', 'expenses', 'expenses:pay', 'acc:900-S001', 'acc:900-S002', 'expenses:office', 'acc:900-U001', 'acc:900-A001', 'acc:900-W001'];

  test('the lines, the groups and the blocks, each with a grip that is not printed; no total or profit; the foot says how', async () => {
    await open();
    expect(draggable()).toEqual(MOVE);
    expect(MOVE.map((id) => nameOf(id).querySelector('svg')?.parentElement?.dataset.screen)).toEqual(MOVE.map(() => ''));
    expect(screen.getByText(HINT)).toBeTruthy();
  });

  test('sorted by a column, nothing: the order is no longer the layout; cleared, all of them again', async () => {
    await open();
    const sort = (choice: string) => { fireEvent.contextMenu(screen.getByRole('columnheader', { name: /^Account/ })); fireEvent.click(screen.getByRole('menuitem', { name: choice })); };
    sort('Sort descending');
    expect(draggable()).toEqual([]);
    sort('Clear sort');
    expect(draggable()).toEqual(MOVE);
  });

  test('while Layout is open, nothing: its Save would put back what was dragged behind it; closed, all of them again', async () => {
    await open();
    const table = screen.getByRole('table', { name: /^Forecast P&L/ });
    const layout = () => fireEvent.click(screen.getAllByRole('button', { name: 'Layout' })[0]!);
    layout();
    expect(draggable()).toEqual([]);
    expect(screen.queryByText(HINT)).toBeNull();
    lift('acc:900-S002');
    expect(mouse('dragOver', nameOf('acc:900-U001'), 0.2)).toBe(false);
    layout();
    expect(draggable()).toEqual(MOVE);
    expect(screen.getByRole('table', { name: /^Forecast P&L/ })).toBe(table);
  });

  test('on a phone, where nothing is dragged, it is not told of', async () => {
    window.history.replaceState(null, '', '/scm/forecast?mobile=1');
    try {
      render(
        <MemoryRouter initialEntries={['/scm/forecast']}><QueryClientProvider client={newClient()}><DialogProvider><ForecastPnl /></DialogProvider></QueryClientProvider></MemoryRouter>,
      );
      expect((await screen.findAllByText('OVERTIME')).length).toBeGreaterThan(0);
      expect(screen.queryByText(HINT)).toBeNull();
    } finally {
      window.history.replaceState(null, '', '/');
      window.sessionStorage.clear();
    }
  });

  test('someone who may not arrange the layout has no grip and is told nothing of it, in either view', async () => {
    auth.arrange = false;
    await open();
    expect(draggable()).toEqual([]);
    expect(screen.queryByText(HINT)).toBeNull();
    lift('acc:900-S002');
    expect(mouse('dragOver', nameOf('acc:900-U001'), 0.2)).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Performance' }).at(-1)!);
    await screen.findByRole('table', { name: /^Forecast P&L, Performance/ });
    expect(draggable()).toEqual([]);
  });
});

describe('scrolling while something is dragged', () => {
  const sized = (el: HTMLElement, scrollHeight: number, clientHeight: number, box: DOMRect) => {
    for (const [k, v] of Object.entries({ scrollHeight, clientHeight })) Object.defineProperty(el, k, { value: v, configurable: true });
    el.getBoundingClientRect = () => box;
  };
  const page = () => {
    document.body.innerHTML = '<main style="overflow-y: auto"><header id="title">Forecast</header><div id="list" style="overflow-x: auto; overflow-y: auto"><i id="line"></i></div></main>';
    const [frame, list] = [document.querySelector('main')!, document.getElementById('list')!];
    sized(frame, 3_000, 900, new DOMRect(200, 0, 1_000, 900));
    sized(list, 2_400, 2_400, new DOMRect(300, -500, 800, 2_400));
    frame.scrollTop = 1_000;
    const at = (clientX: number, clientY: number, on = 'line') => {
      const was = frame.scrollTop;
      scrollWhileDragging({ clientX, clientY, target: document.getElementById(on) }, list);
      return frame.scrollTop - was;
    };
    return { frame, list, at };
  };

  test("near the top or the foot of what the page scrolls in it goes with the mouse, and over the page's title, which covers the rows further up", () => {
    const { at } = page();
    expect([at(500, 10), at(500, 890), at(500, 450), at(500, 180)]).toEqual([-18, 18, 0, 0]);
    expect([at(500, 180, 'title'), at(250, 180, 'title'), at(1_150, 180, 'title'), at(500, 600, 'title')]).toEqual([-18, 0, 0, 0]);
  });

  test("over the title with the list's first row in sight below it, it stays", () => {
    const { list, at } = page();
    sized(list, 2_400, 2_400, new DOMRect(300, 260, 800, 2_400));
    expect(at(500, 180, 'title')).toBe(0);
  });

  test('a list that scrolls by itself goes, its page stays; with nothing that scrolls, nothing does', () => {
    const { frame, list, at } = page();
    sized(list, 2_400, 300, new DOMRect(300, 200, 800, 300));
    list.scrollTop = 100;
    expect([at(500, 210), list.scrollTop]).toEqual([0, 82]);
    expect([at(500, 490), list.scrollTop]).toEqual([0, 100]);
    sized(list, 300, 300, new DOMRect(300, 200, 800, 300));
    sized(frame, 900, 900, new DOMRect(200, 0, 1_000, 900));
    expect([at(500, 10), at(500, 890), list.scrollTop]).toEqual([0, 0, 100]);
    scrollWhileDragging({ clientX: 500, clientY: 10, target: null }, null);
  });

  test("a table in a box that scrolls by itself: down the page goes first, then the box; up the box, from over its headings and the page's title too, then the page", () => {
    document.body.innerHTML = '<main style="overflow-y: auto"><header id="title">Forecast</header><div id="list"><div id="box" style="overflow-y: auto; scroll-padding-top: 140px">'
      + '<table><thead><tr><th id="month"></th></tr></thead><tbody><tr><td id="line"></td></tr></tbody></table></div></div></main>';
    const [frame, list, box] = [document.querySelector('main')!, document.getElementById('list')!, document.getElementById('box')!];
    sized(frame, 1_100, 900, new DOMRect(200, 0, 1_000, 900));
    sized(box, 2_400, 700, new DOMRect(300, 300, 800, 700));
    list.getBoundingClientRect = () => new DOMRect(300, 300, 800, 700);
    const from = (down: number, pageDown: number, clientY: number, on = 'line') => {
      [box.scrollTop, frame.scrollTop] = [down, pageDown];
      scrollWhileDragging({ clientX: 500, clientY, target: document.getElementById(on) }, list);
      return [box.scrollTop, frame.scrollTop];
    };
    expect([from(1_000, 0, 890), from(1_000, 199, 890), from(1_700, 200, 890), from(1_000, 0, 600)]).toEqual([[1_000, 18], [1_018, 199], [1_700, 200], [1_000, 0]]);
    expect([from(1_000, 200, 430, 'month'), from(1_000, 200, 60, 'title'), from(0, 200, 10, 'title'), from(0, 200, 430, 'month')]).toEqual([[982, 200], [982, 200], [0, 182], [0, 200]]);
  });

  test('a row held on the page scrolls it, let go it does not', async () => {
    await open();
    const table = row('acc:900-S002').closest<HTMLElement>('table')!;
    const frame = document.body;
    frame.style.overflowY = 'auto';
    sized(frame, 3_000, 900, new DOMRect(0, 0, 1_440, 900));
    frame.scrollTop = 500;
    const overAt = (clientY: number) => { fireEvent(table, new MouseEvent('dragover', { bubbles: true, clientY })); return frame.scrollTop; };
    expect(overAt(10)).toBe(500);
    lift('acc:900-S002');
    expect([overAt(10), overAt(890), overAt(890)]).toEqual([482, 500, 518]);
    fireEvent.dragEnd(nameOf('acc:900-S002'));
    expect(overAt(10)).toBe(518);
    frame.style.overflowY = '';
  });
});
