/* Typing over the Forecast P&L's Performance view (owner 2026-12-15: 「Forecast Performance 要可以手动
   更改，by amount or percentage (for department side那边也是）」, then 「做第 2 点」). Pinned, on a made-up
   server that keeps what is sent:
     • a box for RM and one for % on every line, the sales and the service RM alone; totals, categories and the
       charges between departments are worked out;
     • typed on All departments: sent to each department by the line's usual shares; on a department: its own;
       All departments follows, coloured, naming whose it is;
     • it shows at once, before the save is back; a typed Sales moves what follows it;
     • emptied: back to the system's figure, on All departments for every department;
     • on All departments it asks before what departments typed themselves goes (owner 2026-12-23, asked 「在 All 填的数会盖掉
       部门自己填的数，要先跳提醒吗？」: 「加提醒」), and sends nothing until then; a figure typed there itself is not asked about;
     • what is no number is sent nowhere and stays in red until corrected or Esc; nothing changed, nothing sent;
     • a refused save puts the figure back and says which and why; two saves go one after the other;
     • a line with no figure is typed once Empty lines is on; a month only typed in is shown;
     • a supplier's rebate follows the month's mattress & sofa cost, typed or the fairs' (owner 2026-12-28); a figure typed wins;
     • it stands in the group the P&L's layout puts it in (owner 2026-12-28), typed there too; the group's figure opens it;
     • a figure at its average opens the lines booked over those months, on All departments the whole company's (owner
       2026-12-30: 「我说的点不开是点不开看detail ledger」);
     • the page is not left without asking while a box is being typed in or stands in red; a figure saved asks nothing;
     • someone who may not write sees the typed figures and no box.
   What each box's text means is forecastPerformanceView.test.ts; the arithmetic backend/tests/forecastTyped.test.ts. */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { DialogProvider } from '../../hooks/useDialog';
import { withTyping, type ForecastDepartmentsResponse, type ForecastFairsResponse, type ForecastResponse, type ForecastTyping } from '../../vendor/scm/lib/forecast-queries';
import { typedOn, type ForecastAccount, type TypedGrid } from '../../vendor/shared/forecast-pnl';

const fetched = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => fetched(...a) }));
const notify = vi.fn();
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: (o: unknown) => notify(o) }));
vi.mock('../../lib/activeCompany', async (importOriginal) => ({ ...(await importOriginal<object>()), getActiveCompanyId: () => 1 }));
const auth = { write: true };
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null, can: (p: string) => p !== 'scm.payment_voucher.write' || auth.write, pageAccess: () => 'full' }) }));

import { leaveGuardActive } from '../../lib/leaveGuard';
import { costRebates } from '../../vendor/shared/forecast-pnl';
import { rebateSays } from './ForecastPerformance';
import { ForecastPnl } from './ForecastPnl';
import { cellAt, figures, row, shares } from './forecastTable.testutil';
import f from './reports/Forecast.module.css';
import s from './reports/FinanceGrid.module.css';

const ACCOUNTS: ForecastAccount[] = [
  { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
  { code: '900-R032', name: 'RENTAL - EXHIBITION', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-A001', name: 'ADVERT', section: 'EXPENSES', type: 'EXPENSE' },
];
const FORECAST: ForecastResponse = { months: {}, accounts: ACCOUNTS, layout: { stored: true, blocks: {} }, sellsAtFairs: true };
const FAIRS: ForecastFairsResponse = {
  from: '2026-12', to: '2027-11', sellsAtFairs: true, standIns: { sales: ['500-0003'], rental: ['900-R032'] },
  months: [
    { month: '2026-12', events: 3, estimated: 2, amounts: { sales: 20_000_000, cogs_matt_sofa: 8_000_000, rental: 1_500_000, commission: 2_000_000 } },
    { month: '2027-01', events: 1, estimated: 1, amounts: { sales: 5_000_000 } },
  ],
};
const DEPTS: ForecastDepartmentsResponse = {
  departments: {
    months: ['2026-09', '2026-10', '2026-11'],
    columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'operation', label: 'Operation' }, { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' }],
    selling: 'exhibition', setupDismantle: null,
    lines: { '900-S001': { operation: 1_500_000, ga: 500_000 } },
    homes: { '900-S001': 'ga', '900-A001': 'ga' },
    figures: [],
    between: [{ id: 'charge:ga', label: 'G&A share', payer: 'exhibition', payee: 'ga', bp: 600, averageSen: 0 }],
    salesShares: {}, places: null,
    rebates: [{
      supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1250, salesTiers: [], sponsorOnBp: 8000, salesOnBp: 0, costBp: 1250, displayBp: 0,
      lines: [{ id: 'rebate:400-R001:sponsor', label: 'Supplier rebate (estimate)', kind: 'sponsor' }],
    }],
  },
};

let stored: TypedGrid;
let sent: ForecastTyping[];
let answer: (change: ForecastTyping) => Promise<unknown>;

beforeEach(() => {
  auth.write = true;
  stored = {};
  sent = [];
  notify.mockClear();
  fetched.mockReset();
  answer = async (change) => {
    stored = withTyping(stored, change);
    return { month: change.month, line: change.line, cells: typedOn(stored, change.month, change.line) };
  };
  fetched.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PUT') {
      const change = JSON.parse(init.body ?? '{}') as ForecastTyping;
      sent.push(change);
      return answer(change);
    }
    if (path === '/accounting/forecast') return Promise.resolve(FORECAST);
    if (path.startsWith('/accounting/forecast/fairs?')) return Promise.resolve(FAIRS);
    if (path === '/accounting/forecast/departments') return Promise.resolve(DEPTS);
    if (path === '/accounting/forecast/performance') return Promise.resolve({ months: stored });
    return Promise.reject(new Error(`unexpected read ${path}`));
  });
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-15T04:00:00Z'));
  return () => { vi.useRealTimers(); };
});

const page = (search = '') => render(
  <MemoryRouter initialEntries={[`/scm/forecast?fbasis=performance${search}`]}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DialogProvider><ForecastPnl /></DialogProvider></QueryClientProvider>
  </MemoryRouter>,
);
const draw = async (search = '') => { page(search); await screen.findByRole('table', { name: /^Forecast P&L, Performance/ }); };
const box = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const SALARY = '2026-12 900-S001 · SALARY';
const pair = (label: string) => [box(`${label} amount`).value, box(`${label} percent`).value];
const coloured = (label: string) => ['amount', 'percent'].map((kind) => box(`${label} ${kind}`).classList.contains(f.typeOn!));
const type = (label: string, value: string) => {
  const el = box(label);
  act(() => el.focus());
  fireEvent.change(el, { target: { value } });
  fireEvent.keyDown(el, { key: 'Enter' });
};
const decOf = (id: string) => figures(id)[1];
const asks = () => screen.queryByText(/^(Replace|Clear) the departments' own figures\?$/)?.nextElementSibling?.textContent ?? null;
const reply = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); expect(asks()).toBeNull(); };
const department = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Department' })).getByRole('button', { name }));

test("how each of a supplier's rebates is worked out for a month's cost, a tier not reached at 0%", () => {
  const [r] = costRebates([{
    supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1200, salesTiers: [{ fromSen: 3_000_000, bp: 200 }], sponsorOnBp: 9000, salesOnBp: 8000, costBp: 5000, displayBp: 450, lines: [],
  }], 8_000_000);
  const goods = "REBATE CO's goods this month: 50% of the mattress & sofa cost of 80,000.00, 40,000.00, as over Sep 2026 – Nov 2026.";
  const says = (kind: 'sponsor' | 'sales' | 'display') => rebateSays(r!, kind, 8_000_000, 'Sep 2026 – Nov 2026');
  expect(says('sponsor')).toBe(`12% of 36,000.00, the part of its goods the rebate is given on. ${goods}`);
  expect(says('sales')).toBe(`2% of 32,000.00, the part of its goods the rebate is given on. ${goods}`);
  expect(says('display')).toBe(`4.5% of its goods, as the display discounts on its POs were. ${goods}`);
  expect(rebateSays({ ...r!, salesBp: 0 }, 'sales', 8_000_000, 'x')).toMatch(/^0% of 32,000\.00, /);
});

test("a figure at its average opens the lines booked over the months averaged, on All departments the whole company's; a rebate's too", async () => {
  const asked: string[] = [];
  const usual = fetched.getMockImplementation()!;
  fetched.mockImplementation((path: string, init?: object) => {
    if (!path.startsWith('/acc-events/departments/lines?')) return usual(path, init);
    asked.push(path);
    return Promise.resolve({ lines: [], totalSen: 0, releaseEstimate: null });
  });
  const lines = (at: string) => `/acc-events/departments/lines?${at.replace('&', '&dbasis=performance&from=2026-09-01&to=2026-11-30&')}`;
  const open = (id: string) => {
    fireEvent.click(within(cellAt(id, '2026-12')).getByRole('button'));
    fireEvent.click(screen.getByRole('button', { name: 'Show the lines booked over Sep 2026 – Nov 2026' }));
  };
  await draw();
  open('acc:900-S001');
  await waitFor(() => expect(asked.at(-1)).toBe(lines('view=all&block=expenses&d=all&keys=900-S001')));
  open('fig:rebate:400-R001:sponsor');
  await waitFor(() => expect(asked.at(-1)).toBe(lines('view=all&block=otherIncome&d=all&keys=rebate%3A400-R001%3Asponsor')));
  department('Operation');
  open('acc:900-S001');
  await waitFor(() => expect(asked.at(-1)).toBe(lines('view=dept&block=expenses&d=operation&keys=900-S001')));
});

describe('typing over the Performance view', () => {
  test('a box for RM and one for % on every line, RM alone on the sales; the rest is worked out', async () => {
    await draw();
    expect(pair(SALARY)).toEqual(['20,000.00', '10.0%']);
    expect(pair('2026-12 Rental')).toEqual(['15,000.00', '7.5%']);
    expect(pair('2026-12 Supplier rebate (estimate)')).toEqual(['1,000.00', '0.5%']);
    expect(box('2026-12 Sales amount').value).toBe('200,000.00');
    expect(screen.queryByLabelText('2026-12 Sales percent')).toBeNull();
    expect(shares('fair:sales')).toEqual(['100.0%', '100.0%', '100.0%']);
    expect(pair('2027-01 Rental')).toEqual(['', '']);
    expect([box('2027-01 Rental amount'), box(`${SALARY} percent`)].map((x) => x.closest('td')?.dataset.column)).toEqual(['Jan 2027', 'Dec 2026']);
    expect([box('2027-01 Rental amount').title, box(`${SALARY} percent`).title]).toEqual(['Jan 2027', 'Dec 2026. Its monthly average over Sep 2026 – Nov 2026, not keyed on Actual.']);
    for (const id of ['expenses:fairs', 'total:expenses:fairs', 'total:expenses', 'gross', 'net']) expect(row(id).querySelector('input'), id).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'About these figures' }));
    expect(screen.getByText('All departments is the departments added up. A figure typed here is shared out to them by their usual share.')).toBeTruthy();
    department('G&A');
    expect(row('between:charge:ga').querySelector('input')).toBeNull();
    expect(screen.getByText('Typed for this department only.')).toBeTruthy();
  });

  test('typed on All departments: each department takes its usual share, at once; the other box and the totals follow', async () => {
    await draw();
    let back = () => {};
    const kept = answer;
    answer = (change) => new Promise((resolve) => { back = () => resolve(kept(change)); });
    type(`${SALARY} amount`, '30000');
    expect(pair(SALARY)).toEqual(['30,000.00', '15.0%']);
    expect(coloured(SALARY)).toEqual([true, false]);
    expect(box(`${SALARY} amount`).title).toBe("Dec 2026. Typed for Operation, G&A. The system's figure is 20,000.00. Empty the box to go back to it.");
    expect(decOf('total:expenses')).toBe('65,000.00');
    await waitFor(() => expect(sent).toEqual([{ month: '2026-12', line: 'acc:900-S001', cells: { operation: { amtSen: 2_250_000 }, ga: { amtSen: 750_000 } } }]));
    expect(screen.queryByText(/: saved/)).toBeNull();
    back();
    expect(await screen.findByText('900-S001 · SALARY, Dec 2026: saved')).toBeTruthy();
    expect(pair(SALARY)).toEqual(['30,000.00', '15.0%']);
    department('Operation');
    expect(pair(SALARY)).toEqual(['22,500.00', '11.3%']);
    expect(box(`${SALARY} amount`).title).toBe("Dec 2026. Typed. The system's figure is 15,000.00. Empty the box to go back to it.");
  });

  test('a % typed for a department is that department’s alone; All departments adds it up and says whose it is', async () => {
    await draw('&fdept=ga');
    type(`${SALARY} percent`, '12.34');
    expect(pair(SALARY)).toEqual(['24,680.00', '12.34%']);
    expect(coloured(SALARY)).toEqual([false, true]);
    await waitFor(() => expect(sent).toEqual([{ month: '2026-12', line: 'acc:900-S001', cells: { ga: { bp: 1234 } } }]));
    department('All departments');
    expect(pair(SALARY)).toEqual(['39,680.00', '19.84%']);
    expect(coloured(SALARY)).toEqual([false, true]);
    expect(box(`${SALARY} percent`).title).toMatch(/^Dec 2026\. Typed for G&A\. The system's figure is 20,000\.00\./);
    department('Operation');
    expect(coloured(SALARY)).toEqual([false, false]);
    expect(pair(SALARY)).toEqual(['15,000.00', '7.5%']);
  });

  test('a typed Sales moves the cost of goods and the commission, not the rental; the charges between departments too', async () => {
    await draw('&fdept=exhibition');
    expect(decOf('between:charge:ga')).toBe('(12,000.00)');
    type('2026-12 Sales amount', '100,000');
    expect([box('2026-12 Cost of goods: mattress & sofa amount').value, box('2026-12 Commission amount').value, box('2026-12 Rental amount').value]).toEqual(['40,000.00', '10,000.00', '15,000.00']);
    expect(coloured('2026-12 Commission')).toEqual([false, false]);
    expect(decOf('between:charge:ga')).toBe('(6,000.00)');
    await waitFor(() => expect(sent).toEqual([{ month: '2026-12', line: 'fair:sales', cells: { exhibition: { amtSen: 10_000_000 } } }]));
  });

  /* Owner 2026-12-28. */
  test("a supplier's rebate follows the month's mattress & sofa cost, typed or moved by the sales, and says how; a figure typed wins, and emptied goes back", async () => {
    const REBATE = '2026-12 Supplier rebate (estimate)';
    const how = (cost: string, goods: string, base: string) =>
      `Dec 2026. 12.5% of ${base}, the part of its goods the rebate is given on. REBATE CO's goods this month: 12.5% of the mattress & sofa cost of ${cost}, ${goods}, as over Sep 2026 – Nov 2026.`;
    await draw();
    expect([pair(REBATE), box(`${REBATE} amount`).title]).toEqual([['1,000.00', '0.5%'], how('80,000.00', '10,000.00', '8,000.00')]);
    expect([box(`${REBATE} amount`), box(`${SALARY} amount`)].map((x) => x.classList.contains(f.averaged!))).toEqual([false, true]);
    type('2026-12 Cost of goods: mattress & sofa amount', '160000');
    expect([pair(REBATE), box(`${REBATE} amount`).title]).toEqual([['2,000.00', '1.0%'], how('160,000.00', '20,000.00', '16,000.00')]);
    expect(coloured(REBATE)).toEqual([false, false]);
    type('2026-12 Cost of goods: mattress & sofa amount', '');
    type('2026-12 Sales amount', '100000');
    expect(pair(REBATE)).toEqual(['500.00', '0.5%']);
    type(`${REBATE} amount`, '750');
    expect([pair(REBATE), coloured(REBATE)]).toEqual([['750.00', '0.8%'], [true, false]]);
    expect(box(`${REBATE} amount`).title).toBe("Dec 2026. Typed for Exhibition. The system's figure is 500.00. Empty the box to go back to it.");
    type(`${REBATE} amount`, '');
    expect([pair(REBATE), coloured(REBATE)]).toEqual([['500.00', '0.5%'], [false, false]]);
    await waitFor(() => expect(sent.map((x) => x.line)).toEqual(['fair:cogs_matt_sofa', 'fair:cogs_matt_sofa', 'fair:sales', 'fig:rebate:400-R001:sponsor', 'fig:rebate:400-R001:sponsor']));
  });

  test("a rebate the layout places in a group: typed there, in the group's total, listed where the group is opened; not placed, under Unassigned; the totals the same", async () => {
    const REBATE = '2026-12 Supplier rebate (estimate)';
    const [ID, GROUP] = ['fig:rebate:400-R001:sponsor', 'otherIncome:cat:reb'];
    const layout = { stored: true, blocks: { otherIncome: [{ kind: 'category' as const, id: 'cat:reb', label: 'Rebates', children: [{ kind: 'account' as const, code: 'rebate:400-R001:sponsor' }] }] } };
    const usual = fetched.getMockImplementation()!;
    await draw();
    expect([row(GROUP), row('otherIncome:unassigned').textContent, decOf(ID)]).toEqual([null, expect.stringMatching(/^Unassigned/), '1,000.00']);
    const net = decOf('net');
    cleanup();
    fetched.mockImplementation((path: string, init?: object) => (path === '/accounting/forecast' ? Promise.resolve({ ...FORECAST, layout }) : usual(path, init)));
    await draw();
    expect([row('otherIncome:unassigned'), row(GROUP).textContent, pair(REBATE), decOf('net')]).toEqual([null, expect.stringMatching(/^Rebates/), ['1,000.00', '0.5%'], net]);
    type(`${REBATE} amount`, '750');
    expect([pair(REBATE), decOf('total:otherIncome')]).toEqual([['750.00', '0.4%'], '750.00']);
    fireEvent.click(screen.getByRole('button', { name: 'Close Rebates' }));
    expect([row(ID), decOf(GROUP)]).toEqual([null, '750.00']);
    fireEvent.click(within(cellAt(GROUP, '2026-12')).getByRole('button'));
    expect(screen.getByRole('region', { name: /^Lines of Rebates/ }).textContent).toContain('Supplier rebate (estimate)');
  });

  test('emptied on All departments: every department’s typed figure goes, whoever it was typed for', async () => {
    stored = { '2026-12': { 'acc:900-S001': { exhibition: { amtSen: 100 }, ga: { bp: 500 } }, 'acc:900-A001': { ga: { amtSen: 1 } } } };
    await draw();
    expect(coloured(SALARY)).toEqual([true, true]);
    type(`${SALARY} percent`, '');
    expect(asks()).toBe('900-S001 · SALARY, Dec 2026\n\nExhibition: 1.00\nG&A: 5.0%\n\nEmptying the box on All departments takes these off too.');
    await reply('Clear them');
    expect(pair(SALARY)).toEqual(['20,000.00', '10.0%']);
    expect(coloured(SALARY)).toEqual([false, false]);
    expect(await screen.findByText("900-S001 · SALARY, Dec 2026: back to the system's figure")).toBeTruthy();
    expect(sent).toEqual([{ month: '2026-12', line: 'acc:900-S001', cells: { exhibition: null, ga: null } }]);
    expect(stored).toEqual({ '2026-12': { 'acc:900-A001': { ga: { amtSen: 1 } } } });
  });

  test('typed on All departments over what a department typed: nothing is sent or shown until it is agreed to', async () => {
    stored = { '2026-12': { 'acc:900-S001': { operation: { amtSen: 1_000_000 } } } };
    await draw();
    type(`${SALARY} amount`, '30000');
    expect(asks()).toBe('900-S001 · SALARY, Dec 2026\n\nOperation: 10,000.00\n\n30,000.00 typed on All departments takes their place, shared out to the departments by their usual share.');
    expect([pair(SALARY), leaveGuardActive()]).toEqual([['15,000.00', '7.5%'], true]);
    await reply('Keep theirs');
    expect([pair(SALARY), leaveGuardActive(), sent]).toEqual([['15,000.00', '7.5%'], false, []]);
    type(`${SALARY} amount`, '30000');
    await reply('Replace them');
    expect(pair(SALARY)).toEqual(['30,000.00', '15.0%']);
    await waitFor(() => expect(sent).toEqual([{ month: '2026-12', line: 'acc:900-S001', cells: { operation: { amtSen: 2_250_000 }, ga: { amtSen: 750_000 } } }]));
  });

  test('a figure typed on All departments itself, typed over or emptied there, is not asked about; nor a line of one department', async () => {
    stored = { '2026-12': { 'fair:sales': { exhibition: { amtSen: 10_000_000 } } } };
    await draw();
    type(`${SALARY} percent`, '15');
    type(`${SALARY} amount`, '40000');
    type(`${SALARY} amount`, '');
    type('2026-12 Sales amount', '90000');
    expect(asks()).toBeNull();
    await waitFor(() => expect(sent.map((x) => [x.line, x.cells])).toEqual([
      ['acc:900-S001', { operation: { bp: 1125 }, ga: { bp: 375 } }],
      ['acc:900-S001', { operation: { amtSen: 3_000_000 }, ga: { amtSen: 1_000_000 } }],
      ['acc:900-S001', { operation: null, ga: null }],
      ['fair:sales', { exhibition: { amtSen: 9_000_000 } }],
    ]));
    department('G&A');
    type(`${SALARY} amount`, '100');
    expect(asks()).toBeNull();
  });

  test('no number: in red with what to enter, sent nowhere; corrected it is saved, Esc puts the figure back', async () => {
    await draw();
    type(`${SALARY} amount`, '30 000 x');
    expect(box(`${SALARY} amount`).value).toBe('30 000 x');
    expect(box(`${SALARY} amount`).getAttribute('aria-invalid')).toBe('true');
    expect(box(`${SALARY} amount`).classList.contains(f.typeBad!)).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('Enter a number, like 1980 or 45.');
    expect(decOf('total:expenses')).toBe('55,000.00');
    fireEvent.keyDown(box(`${SALARY} amount`), { key: 'Escape' });
    expect(box(`${SALARY} amount`).value).toBe('20,000.00');
    expect(box(`${SALARY} amount`).getAttribute('aria-invalid')).toBe('false');
    type('2026-12 Sales amount', '-5');
    expect(box('2026-12 Sales amount').classList.contains(f.typeBad!)).toBe(true);
    expect(sent).toEqual([]);
    type('2026-12 Sales amount', '5');
    await waitFor(() => expect(sent).toHaveLength(1));
  });

  test('left with a box being typed in, or in red, the page asks first; a figure saved, or put back, asks nothing', async () => {
    await draw();
    const salary = box(`${SALARY} amount`);
    act(() => salary.focus());
    fireEvent.change(salary, { target: { value: '30000' } });
    expect(leaveGuardActive()).toBe(true);
    fireEvent.keyDown(salary, { key: 'Enter' });
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(leaveGuardActive()).toBe(false);
    type(`${SALARY} amount`, 'abc');
    expect(leaveGuardActive()).toBe(true);
    fireEvent.keyDown(salary, { key: 'Escape' });
    expect(leaveGuardActive()).toBe(false);
  });

  test('looked at and left, or typed back the same: nothing is sent', async () => {
    await draw();
    const el = box(`${SALARY} amount`);
    act(() => el.focus());
    act(() => el.blur());
    type(`${SALARY} amount`, '20,000.00');
    type('2027-01 Rental amount', ' ');
    expect(sent).toEqual([]);
    expect(coloured(SALARY)).toEqual([false, false]);
  });

  test('a refused save: the figure before it is back, and which and why are said', async () => {
    stored = { '2026-12': { 'acc:900-S001': { ga: { amtSen: 1_000_000 } } } };
    await draw();
    expect(box(`${SALARY} amount`).value).toBe('25,000.00');
    let refuse = () => {};
    answer = () => new Promise((_, reject) => { refuse = () => reject(new Error('900-S001 is not a line of the forecast.')); });
    type(`${SALARY} amount`, '99');
    await reply('Replace them');
    expect(box(`${SALARY} amount`).value).toBe('99.00');
    refuse();
    await waitFor(() => expect(notify).toHaveBeenCalledWith({ title: '900-S001 · SALARY, Dec 2026 was not saved', body: '900-S001 is not a line of the forecast.', tone: 'error' }));
    expect(box(`${SALARY} amount`).value).toBe('25,000.00');
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('two typed one after the other are saved in that order, the second waiting for the first; both show meanwhile', async () => {
    await draw('&fdept=ga');
    const waiting: Array<() => void> = [];
    const kept = answer;
    answer = (change) => new Promise((resolve) => { waiting.push(() => resolve(kept(change))); });
    type(`${SALARY} amount`, '100');
    type('2027-01 900-S001 · SALARY amount', '200');
    type(`${SALARY} amount`, '300');
    expect([box(`${SALARY} amount`).value, box('2027-01 900-S001 · SALARY amount').value]).toEqual(['300.00', '200.00']);
    await waitFor(() => expect(sent).toHaveLength(1));
    for (const n of [1, 2, 3]) {
      await waitFor(() => expect(waiting).toHaveLength(n));
      await act(async () => waiting[n - 1]!());
    }
    expect(sent.map((x) => [x.month, x.cells.ga])).toEqual([['2026-12', { amtSen: 10_000 }], ['2027-01', { amtSen: 20_000 }], ['2026-12', { amtSen: 30_000 }]]);
    expect([box(`${SALARY} amount`).value, box('2027-01 900-S001 · SALARY amount').value]).toEqual(['300.00', '200.00']);
  });

  test('a line with no figure: opened by Empty lines, typed, and kept once they are hidden again, at zero too', async () => {
    await draw('&fdept=operation');
    expect(screen.queryByLabelText('2026-12 900-A001 · ADVERT amount')).toBeNull();
    expect(screen.queryByLabelText('2026-12 Supplier rebate (estimate) amount')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Empty lines' }));
    expect(row('fair:rental')).toBeNull();
    expect(row('acc:900-R032')).toBeNull();
    expect(box('2026-12 Supplier rebate (estimate) amount').value).toBe('');
    type('2026-12 900-A001 · ADVERT amount', '0');
    await waitFor(() => expect(sent).toEqual([{ month: '2026-12', line: 'acc:900-A001', cells: { operation: { amtSen: 0 } } }]));
    fireEvent.click(screen.getByRole('switch', { name: 'Empty lines' }));
    expect(pair('2026-12 900-A001 · ADVERT')).toEqual(['0.00', '0.0%']);
    expect(screen.queryByLabelText('2026-12 Supplier rebate (estimate) amount')).toBeNull();
  });

  test('a month with only a typed figure is shown; one before this month is not', async () => {
    stored = { '2026-11': { 'acc:900-S001': { ga: { amtSen: 1 } } }, '2027-08': { 'fair:sales': { exhibition: { amtSen: 3_000_000 } } } };
    await draw();
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Account', 'TotalDec 2026 – Aug 2027', 'Dec 2026', 'Jan 2027', 'Aug 2027']);
    expect(box('2027-08 Sales amount').value).toBe('30,000.00');
  });

  test('someone who may not write: the typed figures, marked and explained, and no box', async () => {
    auth.write = false;
    stored = { '2026-12': { 'acc:900-S001': { ga: { bp: 1234 } } } };
    await draw('&fdept=ga');
    expect(document.querySelector('table input')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    expect(screen.queryByRole('switch', { name: 'Empty lines' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'About these figures' }));
    const typedOne = cellAt('acc:900-S001', '2026-12');
    expect([decOf('acc:900-S001'), shares('acc:900-S001')[1], typedOne.title]).toEqual(['24,680.00', '12.3%', "Typed. The system's figure is 5,000.00."]);
    expect(typedOne.classList.contains(s.lookTyped!)).toBe(true);
    expect(screen.queryByText('Typed for this department only.')).toBeNull();
  });

  test('the typed figures not read: said, no table', async () => {
    fetched.mockImplementation((path: string) => (path === '/accounting/forecast/performance' ? Promise.reject(Object.assign(new Error('Not for you.'), { status: 403 }))
      : Promise.resolve(path === '/accounting/forecast/departments' ? DEPTS : path === '/accounting/forecast' ? FORECAST : FAIRS)));
    page();
    expect(await screen.findByText('Not for you.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
