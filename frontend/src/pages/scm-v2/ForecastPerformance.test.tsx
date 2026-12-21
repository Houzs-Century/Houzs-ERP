/* Typing over the Forecast P&L's Performance view (owner 2026-12-15: 「Forecast Performance 要可以手动
   更改，by amount or percentage (for department side那边也是）」, then 「做第 2 点」). Pinned, on a made-up
   server that keeps what is sent:
     • a box for RM and one for % on every line, the sales and the service RM alone; totals, categories and the
       charges between departments are worked out;
     • typed on All departments: sent to each department by the line's usual shares; on a department: its own;
       All departments follows, coloured, naming whose it is;
     • it shows at once, before the save is back; a typed Sales moves what follows it;
     • emptied: back to the system's figure, on All departments for every department;
     • what is no number is sent nowhere and stays in red until corrected or Esc; nothing changed, nothing sent;
     • a refused save puts the figure back and says which and why; two saves go one after the other;
     • a line with no figure is typed from Show empty lines; a month only typed in is shown;
     • someone who may not write sees the typed figures and no box.
   What each box's text means is forecastPerformanceView.test.ts; the arithmetic backend/tests/forecastTyped.test.ts. */

import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { withTyping, type ForecastDepartmentsResponse, type ForecastFairsResponse, type ForecastTyping } from '../../vendor/scm/lib/forecast-queries';
import { typedOn, type ForecastAccount, type ForecastGrid, type TypedGrid } from '../../vendor/shared/forecast-pnl';

const fetched = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => fetched(...a) }));
const notify = vi.fn();
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: (o: unknown) => notify(o) }));
const auth = { write: true };
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null, can: (p: string) => p !== 'scm.payment_voucher.write' || auth.write, pageAccess: () => 'full' }) }));

import { ForecastPerformance } from './ForecastPerformance';
import { useForecastColumns } from './forecastColumns';
import { forecastBlocks } from './forecastRows';
import f from './reports/Forecast.module.css';

const Performance = (p: Omit<ComponentProps<typeof ForecastPerformance>, 'cols'>) => {
  const cols = useForecastColumns('forecast:performance');
  return <ForecastPerformance {...p} cols={cols} />;
};

const ACCOUNTS: ForecastAccount[] = [
  { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
  { code: '900-R032', name: 'RENTAL - EXHIBITION', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-A001', name: 'ADVERT', section: 'EXPENSES', type: 'EXPENSE' },
];
const BLOCKS = forecastBlocks(ACCOUNTS, {}, 1);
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
    figures: [{ id: 'rebate:s1:volume', label: 'Supplier rebate (estimate)', block: 'otherIncome', column: 'exhibition', averageSen: 100_000 }],
    between: [{ id: 'charge:ga', label: 'G&A share', payer: 'exhibition', payee: 'ga', bp: 600, averageSen: 0 }],
    salesShares: {},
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
    if (path.startsWith('/accounting/forecast/fairs?')) return Promise.resolve(FAIRS);
    if (path === '/accounting/forecast/departments') return Promise.resolve(DEPTS);
    if (path === '/accounting/forecast/performance') return Promise.resolve({ months: stored });
    return Promise.reject(new Error(`unexpected read ${path}`));
  });
});

const draw = async (search = '', grid: ForecastGrid = {}) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter initialEntries={[`/scm/forecast?fbasis=performance${search}`]}>
      <QueryClientProvider client={qc}>
        <Performance grid={grid} sup={{}} departments={{}} accounts={ACCOUNTS} blocks={BLOCKS} today="2026-12" onSubtitle={() => {}} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('table', { name: /^Forecast P&L, Performance/ });
};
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
const row = (id: string) => document.querySelector(`[data-row="${id}"]`) as HTMLElement;
const decOf = (id: string) => row(id).querySelectorAll('td')[1]!.textContent;
const department = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Department' })).getByRole('button', { name }));

describe('typing over the Performance view', () => {
  test('a box for RM and one for % on every line, RM alone on the sales; the rest is worked out', async () => {
    await draw();
    expect(pair(SALARY)).toEqual(['20,000.00', '10.0%']);
    expect(pair('2026-12 Rental')).toEqual(['15,000.00', '7.5%']);
    expect(pair('2026-12 Supplier rebate (estimate)')).toEqual(['1,000.00', '0.5%']);
    expect(box('2026-12 Sales amount').value).toBe('200,000.00');
    expect(screen.queryByLabelText('2026-12 Sales percent')).toBeNull();
    expect(row('fair:sales').querySelectorAll('td')[2]!.textContent).toBe('100.0%');
    expect([box('2027-01 Rental amount').value, box('2027-01 Rental amount').placeholder, box('2027-01 Rental percent').placeholder]).toEqual(['', '0.00', '0.0%']);
    expect([box('2027-01 Rental amount'), box(`${SALARY} percent`)].map((x) => x.closest('td')?.dataset.month)).toEqual(['Jan 2027', 'Dec 2026']);
    expect([box('2027-01 Rental amount').title, box(`${SALARY} percent`).title]).toEqual(['Jan 2027', 'Dec 2026. Its monthly average over Sep 2026 – Nov 2026, not keyed on Actual.']);
    for (const id of ['fairs:expenses', 'total:expenses', 'gross-profit', 'net-profit']) expect(row(id).querySelector('input'), id).toBeNull();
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
    expect(screen.queryByText(/saved/)).toBeNull();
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

  test('emptied on All departments: every department’s typed figure goes, whoever it was typed for', async () => {
    stored = { '2026-12': { 'acc:900-S001': { exhibition: { amtSen: 100 }, ga: { bp: 500 } }, 'acc:900-A001': { ga: { amtSen: 1 } } } };
    await draw();
    expect(coloured(SALARY)).toEqual([true, true]);
    type(`${SALARY} percent`, '');
    expect(pair(SALARY)).toEqual(['20,000.00', '10.0%']);
    expect(coloured(SALARY)).toEqual([false, false]);
    expect(await screen.findByText("900-S001 · SALARY, Dec 2026: back to the system's figure")).toBeTruthy();
    expect(sent).toEqual([{ month: '2026-12', line: 'acc:900-S001', cells: { exhibition: null, ga: null } }]);
    expect(stored).toEqual({ '2026-12': { 'acc:900-A001': { ga: { amtSen: 1 } } } });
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
    answer = async () => { throw new Error('900-S001 is not a line of the forecast.'); };
    type(`${SALARY} amount`, '99');
    expect(box(`${SALARY} amount`).value).toBe('99.00');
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

  test('a line with no figure: opened by Show empty lines, typed, and kept once they are hidden again, at zero too', async () => {
    await draw('&fdept=operation');
    expect(screen.queryByLabelText('2026-12 900-A001 · ADVERT amount')).toBeNull();
    expect(screen.queryByLabelText('2026-12 Supplier rebate (estimate) amount')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show empty lines' }));
    expect(document.querySelector('[data-row="fair:rental"]')).toBeNull();
    expect(document.querySelector('[data-row="acc:900-R032"]')).toBeNull();
    expect(box('2026-12 Supplier rebate (estimate) amount').value).toBe('');
    type('2026-12 900-A001 · ADVERT amount', '0');
    await waitFor(() => expect(sent).toEqual([{ month: '2026-12', line: 'acc:900-A001', cells: { operation: { amtSen: 0 } } }]));
    fireEvent.click(screen.getByRole('button', { name: 'Hide empty lines' }));
    expect(pair('2026-12 900-A001 · ADVERT')).toEqual(['0.00', '0.0%']);
    expect(screen.queryByLabelText('2026-12 Supplier rebate (estimate) amount')).toBeNull();
  });

  test('a month with only a typed figure is shown; one before this month is not', async () => {
    stored = { '2026-11': { 'acc:900-S001': { ga: { amtSen: 1 } } }, '2027-08': { 'fair:sales': { exhibition: { amtSen: 3_000_000 } } } };
    await draw();
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent).filter((x) => /\d{4}/.test(x))).toEqual(['Dec 2026', 'Jan 2027', 'Aug 2027']);
    expect(box('2027-08 Sales amount').value).toBe('30,000.00');
  });

  test('someone who may not write: the typed figures, marked and explained, and no box', async () => {
    auth.write = false;
    stored = { '2026-12': { 'acc:900-S001': { ga: { bp: 1234 } } } };
    await draw('&fdept=ga');
    expect(document.querySelector('table input')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show empty lines' })).toBeNull();
    const [, amount, pct] = [...row('acc:900-S001').querySelectorAll('td')];
    expect([amount!.textContent, pct!.textContent, amount!.title]).toEqual(['24,680.00', '12.34%', "Typed. The system's figure is 5,000.00."]);
    expect(amount!.classList.contains(f.typedCell!)).toBe(true);
    expect(screen.queryByText('Typed for this department only.')).toBeNull();
  });

  test('the typed figures not read: said, no table', async () => {
    fetched.mockImplementation((path: string) => (path === '/accounting/forecast/performance' ? Promise.reject(Object.assign(new Error('Not for you.'), { status: 403 }))
      : Promise.resolve(path === '/accounting/forecast/departments' ? DEPTS : FAIRS)));
    render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <Performance grid={{}} sup={{}} departments={{}} accounts={ACCOUNTS} blocks={BLOCKS} today="2026-12" onSubtitle={() => {}} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Not for you.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
