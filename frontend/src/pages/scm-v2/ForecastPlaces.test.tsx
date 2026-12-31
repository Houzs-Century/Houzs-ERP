/* The Forecast P&L's Performance view of a company that sells in its showrooms (owner 2026-12-28: 「performance 要by each
   showroom + exhibition， 每个地方的sales 不一样，each showroom 类似each event」). Pinned, on a made-up server that keeps what
   is sent:
     • every month of the year from this one, the places' sales open under each product's line, a box for each, in grey at
       its 3-month average, one that never sold empty;
     • sales typed for a place count for it alone: its other averages go, any other place keeps its own; 0 for Exhibition is
       a month with no fair, its costs gone too; emptied, the averages are back;
     • the showrooms are under one Showroom (owner 2026-12-29: 「我希望是我点showroom然后才会有each showroom 给我填」): on it a
       column under every month for each one ticked, every line of it to type in, each % of its own sales, and then their Total
       (the same day: 「应该是一个 showroom 就一个 column 吧，然后才会有 monthly total」); what Others holds is said while it is not
       ticked; none ticked, no table;
     • a place's own page, a showroom's the one ticked alone: its sales product by product, every % of its own sales, G&A
       paid on them;
     • any other line typed on All departments is the company's, kept as typed and given out; over a place's own it asks first;
     • operating and logistics (owner 2026-12-29) are in grey at the month's rate of each place's own sales, following what is
       typed, or Finance's figure on Actual given out by them;
     • a month with Auto off on Actual counts only what is typed, and the page says which;
     • a figure opens the places it adds up, and the booked lines of the months averaged under the department they are in,
       All departments' too, the sales and the cost of a product their orders' (owner 2026-12-30: 「我说的点不开是点不开看detail
       ledger」);
     • the files hold the places as the page does, a place's named after it;
     • a line is dragged by its name here too, a product with its places, no place by itself;
     • no Showroom project yet: said, no table; someone who may not write sees no box.
   The arithmetic is backend/tests/forecastPlaces.test.ts, the words forecastPlacesView.test.ts. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { DialogProvider } from '../../hooks/useDialog';
import { withTyping, type ForecastDepartmentsResponse, type ForecastResponse, type ForecastTyping } from '../../vendor/scm/lib/forecast-queries';
import type { ReportSheet } from '../../vendor/scm/lib/report-sheet';
import { FORECAST_BLOCKS, typedOn, type TypedGrid } from '../../vendor/shared/forecast-pnl';

const fetched = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => fetched(...a) }));
vi.mock('../../lib/activeCompany', async (importOriginal) => ({ ...(await importOriginal<object>()), getActiveCompanyId: () => 2 }));
const auth = { write: true };
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null, can: (p: string) => p !== 'scm.payment_voucher.write' || auth.write, pageAccess: () => 'full' }) }));

const xlsx = vi.fn();
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: (...a: unknown[]) => xlsx(...a) }));

import { ForecastPnl } from './ForecastPnl';
import { PLACES, PLACE_ACCOUNTS, PLACE_DEPTS } from './forecastPlaces.testutil';
import { cellAt, figures, figuresOn, headRows, months, row, rowIds, shares } from './forecastTable.testutil';
import f from './reports/Forecast.module.css';

const MONTHS: ForecastResponse['months'] = {};
const LAYOUT: ForecastResponse['layout'] = { stored: true, blocks: Object.fromEntries(FORECAST_BLOCKS.map((block) => [block.key, []])) };
let forecast: ForecastResponse;
let departments: ForecastDepartmentsResponse;
let stored: TypedGrid;
let sent: ForecastTyping[];
let asked: string[];

beforeEach(() => {
  auth.write = true;
  forecast = { months: MONTHS, accounts: PLACE_ACCOUNTS, layout: LAYOUT, sellsAtFairs: false, sellsInShowrooms: true };
  departments = { departments: PLACE_DEPTS };
  stored = {};
  sent = [];
  asked = [];
  xlsx.mockReset();
  fetched.mockReset();
  fetched.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
    asked.push(path);
    if (init?.method === 'PUT') {
      const change = JSON.parse(init.body ?? '{}') as ForecastTyping;
      sent.push(change);
      stored = withTyping(stored, change);
      return Promise.resolve({ month: change.month, line: change.line, cells: typedOn(stored, change.month, change.line) });
    }
    if (path === '/accounting/forecast') return Promise.resolve(forecast);
    if (path === '/accounting/forecast/departments') return Promise.resolve(departments);
    if (path === '/accounting/forecast/performance') return Promise.resolve({ months: stored });
    if (path.startsWith('/acc-events/departments/lines?')) return Promise.resolve({ lines: [], total: { count: 0, sen: 0 } });
    return Promise.reject(new Error(`unexpected read ${path}`));
  });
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
const pair = (label: string) => [box(`${label} amount`).value, box(`${label} percent`).value];
const type = (label: string, value: string) => {
  const el = box(label);
  act(() => el.focus());
  fireEvent.change(el, { target: { value } });
  fireEvent.keyDown(el, { key: 'Enter' });
};
const bar = () => within(screen.getByRole('group', { name: 'Department' })).getAllByRole('button').map((b) => b.textContent);
const department = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Department' })).getByRole('button', { name }));
const ticks = () => within(screen.getByRole('group', { name: 'Showrooms' })).getAllByRole<HTMLInputElement>('checkbox');
const ticked = () => ticks().map((x) => [x.closest('label')!.textContent, x.checked]);
const tick = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Showrooms' })).getByLabelText(name));
const asks = () => screen.queryByText(/^(Replace|Clear) the departments' own figures\?$/)?.nextElementSibling?.textContent ?? null;
const reply = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); expect(asks()).toBeNull(); };
const SOFA = '500-0003 · SOFA';
const BEDDING = '500-0001 · BEDDING';
const ADS = '900-A014 · ADVERTISING';
const decemberByPlace = (product: string) => ['Exhibition', 'North', 'South'].map((place) => box(`2026-12 ${product}, ${place} amount`).value);
const sofaAt = () => decemberByPlace(SOFA);
const beddingAt = () => decemberByPlace(BEDDING);
const dec = (id: string) => months(id)[0];
const decOn = (id: string, on: string | null) => figuresOn(id, on)[1];

describe('the sales, place by place', () => {
  test('under each product a box for every place that sells, in grey at its 3-month average; a year of months, whatever is typed', async () => {
    await draw();
    expect(rowIds().filter((id) => id.startsWith('acc:50'))).toEqual([
      'acc:500-0001', 'acc:500-0001:exhibition', 'acc:500-0001:11', 'acc:500-0001:12', 'acc:500-0003', 'acc:500-0003:exhibition', 'acc:500-0003:11', 'acc:500-0003:12',
      'acc:503-0000', 'acc:503-0000:exhibition', 'acc:503-0000:11', 'acc:503-0000:12',
    ]);
    expect([beddingAt(), sofaAt()]).toEqual([['30,000.00', '20,000.00', ''], ['50,000.00', '100,000.00', '']]);
    expect(box(`2026-12 ${SOFA}, North amount`).classList.contains(f.averaged!)).toBe(true);
    expect(screen.queryByLabelText(`2026-12 ${SOFA}, North percent`)).toBeNull();
    expect(row('acc:500-0003').querySelector('input')).toBeNull();
    expect(months('total:tradingIncome')).toEqual(Array.from({ length: 12 }, () => '204,000.00'));
    expect(pair(`2026-12 ${ADS}`)).toEqual(['8,000.00', '3.9%']);
    expect(asked.filter((p) => p.includes('/fairs'))).toEqual([]);
  });

  test('a line is dragged by its name here too: a product with its places, no place by itself, on a place\'s own page as well', async () => {
    await draw();
    const held = () => [...document.querySelectorAll<HTMLElement>('tr[data-row] > td')].filter((td) => td.draggable).map((td) => td.closest<HTMLElement>('tr')!.dataset.row!);
    expect(held().filter((id) => id.startsWith('acc:50'))).toEqual(['acc:500-0001', 'acc:500-0003', 'acc:503-0000']);
    expect(held()).toContain('acc:900-A014');
    department('Showroom');
    expect(held().filter((id) => id.startsWith('acc:50'))).toEqual(['acc:500-0001', 'acc:500-0003', 'acc:503-0000']);
    tick('South');
    expect(held()).toContain('acc:500-0003');
  });

  test('typed for one place: it sells that alone, any other its average; the cost of goods and the total follow at once', async () => {
    await draw();
    type(`2026-12 ${SOFA}, South amount`, '40000');
    expect([beddingAt(), sofaAt()]).toEqual([['30,000.00', '20,000.00', ''], ['50,000.00', '100,000.00', '40,000.00']]);
    expect([dec('total:tradingIncome'), pair('2026-12 601-0003 · PURCHASE SOFA')]).toEqual(['244,000.00', ['95,000.00', '50.0%']]);
    expect(cellAt('acc:500-0003', '2026-12').title).toBe('The places added up: as typed for South; the orders taken at any other, averaged over Sep 2026 – Nov 2026.');
    expect(await screen.findByText(`${SOFA}, South, Dec 2026: saved`)).toBeTruthy();
    expect(sent).toEqual([{ month: '2026-12', line: 'acc:500-0003', cells: { 12: { amtSen: 4_000_000 } } }]);
    type(`2026-12 ${SOFA}, North amount`, '200000');
    expect([beddingAt(), sofaAt(), dec('acc:503-0000')]).toEqual([['30,000.00', '', ''], ['50,000.00', '200,000.00', '40,000.00'], '']);
    expect(months('acc:503-0000')[1]).toBe('4,000.00');
  });

  test('0 for Exhibition is a month with no fair: no sale and no cost of a fair; emptied, its averages are back', async () => {
    await draw();
    expect([dec('acc:900-R032'), dec('acc:900-A014')]).toEqual(['9,000.00', '8,000.00']);
    type(`2026-12 ${SOFA}, Exhibition amount`, '0');
    expect([beddingAt(), sofaAt()]).toEqual([['', '20,000.00', ''], ['0.00', '100,000.00', '']]);
    expect([dec('acc:900-R032'), dec('acc:900-A014'), months('acc:900-R032')[1]]).toEqual(['', '6,000.00', '9,000.00']);
    type(`2026-12 ${SOFA}, Exhibition amount`, '');
    expect([beddingAt(), sofaAt(), dec('acc:900-R032')]).toEqual([['30,000.00', '20,000.00', ''], ['50,000.00', '100,000.00', ''], '9,000.00']);
    await waitFor(() => expect(sent.map((x) => x.cells)).toEqual([{ exhibition: { amtSen: 0 } }, { exhibition: null }]));
  });

  test('sales typed for a showroom closed since are as if never typed', async () => {
    stored = { '2026-12': { 'acc:500-0003': { 13: { amtSen: 9_000_000 } } } };
    await draw();
    expect([sofaAt(), dec('total:tradingIncome')]).toEqual([['50,000.00', '100,000.00', ''], '204,000.00']);
    expect(cellAt('acc:500-0003', '2026-12').title).toBe('The places added up: the orders taken at each, averaged over Sep 2026 – Nov 2026.');
  });

  test('the places fold away under a product, and open again', async () => {
    await draw();
    fireEvent.click(screen.getByRole('button', { name: 'Hide the places of 500-0003' }));
    expect(row('acc:500-0003:11')).toBeNull();
    expect(row('acc:500-0001:11')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show the places of 500-0003' }));
    expect(sofaAt()).toEqual(['50,000.00', '100,000.00', '']);
  });
});

describe('the Showroom', () => {
  const RENT = '900-R048 · RENTAL NORTH';
  const GOODS = '601-0003 · PURCHASE SOFA';

  test('one Showroom on the bar; pressed, every showroom is ticked and has its column in every month, Exhibition none, then their Total', async () => {
    await draw();
    expect(bar()).toEqual(['All departments', 'Exhibition', 'Showroom', 'G&A']);
    expect(screen.queryByRole('group', { name: 'Showrooms' })).toBeNull();
    department('Showroom');
    expect(ticked()).toEqual([['North', true], ['South', true], ['Others', false]]);
    expect(rowIds().filter((id) => id.startsWith('acc:50'))).toEqual(['acc:500-0001', 'acc:500-0003', 'acc:503-0000']);
    const [top, second] = headRows();
    expect([top!.slice(0, 4), second!.slice(0, 6), headRows().length]).toEqual([['Account', 'Dec 2026 – Nov 2027', 'Dec 2026', 'Jan 2027'], ['North', 'South', 'Total', 'North', 'South', 'Total'], 2]);
    expect(['North', 'South'].map((place) => box(`2026-12 ${SOFA}, ${place} amount`).value)).toEqual(['100,000.00', '']);
    expect(cellAt('acc:500-0003', '2026-12').querySelector('input')).toBeNull();
    expect([decOn('total:tradingIncome', null), decOn('between:charge:ga', null), decOn('net', null)]).toEqual(['124,000.00', '(9,600.00)', '49,400.00']);
    expect([decOn('net', '11'), decOn('net', '12')]).toEqual(['49,400.00', '']);
    fireEvent.click(screen.getByRole('button', { name: 'About these figures' }));
    expect(screen.getByText('Pays G&A 8% of the sales excluding service.')).toBeTruthy();
    expect(screen.getByText('Showroom profit')).toBeTruthy();
  });

  test('typed in a showroom’s column it is that showroom’s; its goods, what it pays and the Total follow at once', async () => {
    await draw('&fdept=showroom');
    type(`2026-12 ${SOFA}, South amount`, '40000');
    const down = (on: string | null) => ['acc:500-0003', 'acc:601-0003', 'total:tradingIncome', 'between:charge:ga'].map((id) => decOn(id, on));
    expect([down('11'), down('12'), down(null)]).toEqual([
      ['100,000.00', '45,000.00', '124,000.00', '(9,600.00)'], ['40,000.00', '20,000.00', '40,000.00', '(3,200.00)'], ['140,000.00', '65,000.00', '164,000.00', '(12,800.00)'],
    ]);
    expect(cellAt('acc:500-0003', '2026-12').title).toBe('North + South, added up: as typed for South; the orders taken at any other, averaged over Sep 2026 – Nov 2026.');
    await waitFor(() => expect(sent).toEqual([{ month: '2026-12', line: 'acc:500-0003', cells: { 12: { amtSen: 4_000_000 } } }]));
  });

  test('every line is typed for each showroom, the costs and expenses too; a % is of its own sales', async () => {
    await draw('&fdept=showroom');
    expect(screen.queryByRole('button', { name: /^(Show|Hide) the/ })).toBeNull();
    expect(cellAt('acc:900-R048', '2026-12').querySelector('input')).toBeNull();
    expect([pair(`2026-12 ${RENT}, North`), pair(`2026-12 ${RENT}, South`)]).toEqual([['8,000.00', '6.5%'], ['', '']]);
    type(`2026-12 ${RENT}, North percent`, '10');
    expect([pair(`2026-12 ${RENT}, North`), decOn('acc:900-R048', null)]).toEqual([['12,400.00', '10.0%'], '12,400.00']);
    expect(cellAt('acc:900-R048', '2026-12').title).toBe('North + South, added up: as typed for North; any other as it stands.');
    await waitFor(() => expect(sent).toEqual([{ month: '2026-12', line: 'acc:900-R048', cells: { 11: { bp: 1000 } } }]));
    expect(pair(`2026-12 ${GOODS}, North`)).toEqual(['45,000.00', '45.0%']);
  });

  test('one ticked alone is its own page, its boxes on the lines; the ticks stay for the next look', async () => {
    await draw('&fdept=showroom');
    tick('South');
    expect(ticked()).toEqual([['North', true], ['South', false], ['Others', false]]);
    expect(pair(`2026-12 ${RENT}`)).toEqual(['8,000.00', '6.5%']);
    expect(headRows()).toHaveLength(1);
    department('All departments');
    department('Showroom');
    expect(ticked()).toEqual([['North', true], ['South', false], ['Others', false]]);
  });

  test('an address that names a showroom shows it alone, under Showroom', async () => {
    await draw('&fdept=11');
    expect(within(screen.getByRole('group', { name: 'Department' })).getByRole('button', { name: 'Showroom' }).getAttribute('aria-pressed')).toBe('true');
    expect(ticked()).toEqual([['North', true], ['South', false], ['Others', false]]);
    tick('South');
    expect(ticked()).toEqual([['North', true], ['South', true], ['Others', false]]);
    expect(cellAt('acc:500-0003', '12|2026-12')).not.toBeNull();
  });

  test('what Others holds is said while it is not ticked; ticked, it counts in the sum', async () => {
    await draw('&fdept=showroom');
    const said = () => screen.queryByText(/^Others is not ticked/)?.textContent ?? null;
    expect(said()).toBe('Others is not ticked: RM 72,000.00 of expenses with no showroom written on them are not in these figures.');
    expect(row('acc:900-A014')).toBeNull();
    tick('Others');
    expect([said(), decOn('acc:900-A014', null), decOn('net', null), decOn('net', 'others')]).toEqual([null, '6,000.00', '43,400.00', '(6,000.00)']);
    expect(pair(`2026-12 ${ADS}, Others`)).toEqual(['6,000.00', '2.9%']);
  });

  test('none ticked: said, no table', async () => {
    await draw('&fdept=showroom');
    tick('North');
    tick('South');
    expect(screen.getByText('Tick at least one showroom.')).toBeTruthy();
    expect(document.querySelector('tr[data-row]')).toBeNull();
    tick('South');
    expect(ticked()).toEqual([['North', false], ['South', true], ['Others', false]]);
  });

  test('a figure opens, in the Total each showroom’s part and the lines booked for those ticked, in a showroom’s column its own', async () => {
    await draw('&fdept=showroom');
    const panel = () => screen.getAllByRole('table').map((t) => t.closest('tr')?.textContent ?? '').find((t) => t !== '') ?? '';
    const lines = (showrooms: string) => `/acc-events/departments/lines?view=dept&dbasis=performance&from=2026-09-01&to=2026-11-30&block=expenses&d=showroom&showrooms=${showrooms}&keys=900-R048`;
    fireEvent.click(within(cellAt('acc:900-R048', '2026-12')).getByRole('button'));
    expect(panel()).toContain('Dec 2026 · Showroom · forecast');
    fireEvent.click(screen.getByRole('button', { name: 'Show the lines booked over Sep 2026 – Nov 2026' }));
    await waitFor(() => expect(asked.at(-1)).toBe(lines('11%2C12')));
    fireEvent.click(screen.getByRole('button', { name: 'Where RENTAL NORTH, Dec 2026 · North comes from' }));
    expect(panel()).toContain('Dec 2026 · North · forecast');
    await waitFor(() => expect(asked.at(-1)).toBe(lines('11')));
    fireEvent.click(within(cellAt('total:expenses', '11|2026-12')).getByRole('button'));
    expect(panel()).toMatch(/Dec 2026 · North · forecast.*900-R048 · RENTAL NORTH.*8,000\.00/);
  });

  test('lines the layout has in blocks that read the other way: each showroom’s figure turned round, its % still of its sales, what is typed its amount', async () => {
    const placed = (...codes: string[]) => codes.map((code) => ({ kind: 'account' as const, code }));
    forecast = { ...forecast, layout: { stored: true, blocks: { ...LAYOUT.blocks, otherIncome: placed('900-R048'), costOfSales: placed('500-0003') } } };
    await draw('&fdept=showroom');
    expect([decOn('acc:900-R048', null), pair(`2026-12 ${RENT}, North`), decOn('acc:500-0003', '11'), pair(`2026-12 ${GOODS}, North`)]).toEqual(['(8,000.00)', ['(8,000.00)', '(6.5%)'], '(100,000.00)', ['45,000.00', '45.0%']]);
    const net = decOn('net', null);
    type(`2026-12 ${RENT}, South amount`, '1000');
    type(`2026-12 ${SOFA}, South amount`, '40000');
    expect([decOn('acc:900-R048', '12'), decOn('acc:900-R048', null), decOn('acc:500-0003', null), pair(`2026-12 ${GOODS}, South`)]).toEqual(['(1,000.00)', '(9,000.00)', '(140,000.00)', ['20,000.00', '50.0%']]);
    expect([net, decOn('net', null)]).toEqual(['49,400.00', '65,200.00']);
    await waitFor(() => expect(sent).toEqual([
      { month: '2026-12', line: 'acc:900-R048', cells: { 12: { amtSen: 100_000 } } }, { month: '2026-12', line: 'acc:500-0003', cells: { 12: { amtSen: 4_000_000 } } },
    ]));
  });

  test('someone who may not write: each showroom’s figures, no box', async () => {
    auth.write = false;
    await draw('&fdept=showroom');
    expect(document.querySelector('table input')).toBeNull();
    expect([decOn('acc:500-0003', '11'), decOn('acc:500-0003', '12'), decOn('acc:500-0003', null)]).toEqual(['100,000.00', '', '100,000.00']);
    fireEvent.click(screen.getByRole('button', { name: 'About these figures' }));
    expect(screen.getByText('The showrooms ticked, side by side in every month, then their Total. A showroom’s % is of its own sales.')).toBeTruthy();
  });
});

describe("a place's own page", () => {
  test('one that never sold: its products to type, every % of its own sales, G&A paid on them', async () => {
    await draw('&fdept=12');
    fireEvent.click(screen.getByRole('button', { name: 'About these figures' }));
    expect(screen.getByText(/^Typed for this place only: it sells what is typed here, or its 3-month average while nothing is\./)).toBeTruthy();
    expect([box(`2026-12 ${BEDDING} amount`).value, box(`2026-12 ${SOFA} amount`).value]).toEqual(['', '']);
    type(`2026-12 ${SOFA} amount`, '40000');
    expect(pair('2026-12 601-0003 · PURCHASE SOFA')).toEqual(['20,000.00', '50.0%']);
    expect([dec('between:charge:ga'), shares('between:charge:ga')[1]]).toEqual(['(3,200.00)', '(8.0%)']);
    expect(dec('net')).toBe('16,800.00');
    expect(screen.getByText('Pays G&A 8% of the sales excluding service.')).toBeTruthy();
    await waitFor(() => expect(sent).toEqual([{ month: '2026-12', line: 'acc:500-0003', cells: { 12: { amtSen: 4_000_000 } } }]));
  });

  test('a % typed there is of its own sales; All departments says whose it is', async () => {
    await draw('&fdept=11');
    expect(box('2026-12 900-R048 · RENTAL NORTH percent').title).toBe('Dec 2026. % of its own sales. Its monthly average over Sep 2026 – Nov 2026, not keyed on Actual.');
    type('2026-12 900-R048 · RENTAL NORTH percent', '10');
    expect(pair('2026-12 900-R048 · RENTAL NORTH')).toEqual(['12,400.00', '10.0%']);
    await waitFor(() => expect(sent).toEqual([{ month: '2026-12', line: 'acc:900-R048', cells: { 11: { bp: 1000 } } }]));
    department('All departments');
    expect(pair('2026-12 900-R048 · RENTAL NORTH')).toEqual(['12,400.00', '6.08%']);
    expect(box('2026-12 900-R048 · RENTAL NORTH amount').title).toBe('Dec 2026. Typed for North. Empty the box to go back to 8,000.00.');
  });

  test('G&A is paid by every place, and what names no place sells nothing', async () => {
    await draw('&fdept=ga');
    fireEvent.click(screen.getByRole('button', { name: 'About these figures' }));
    expect(screen.getByText('Paid 8% of the sales excluding service by Exhibition, Showroom.')).toBeTruthy();
    expect(dec('between:charge:ga')).toBe('16,000.00');
    department('Showroom');
    tick('Others');
    tick('North');
    tick('South');
    expect(screen.getByText("What names no place. Typed for it only. Every % is of the company's sales.")).toBeTruthy();
    expect(rowIds().some((id) => id.startsWith('acc:50'))).toBe(false);
    expect(pair(`2026-12 ${ADS}`)).toEqual(['6,000.00', '2.9%']);
  });
});

describe('the files', () => {
  const file = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => { expect(xlsx).toHaveBeenCalledTimes(1); });
    const [sheet, name] = xlsx.mock.calls[0] as [ReportSheet, string];
    const { columns, rows } = sheet.tables[0]!;
    return { name, title: sheet.title, meta: sheet.meta, rows: rows.map((r) => r.label), columns: columns.slice(0, 12).map((c) => [c.over, c.label]) };
  };

  test("All departments: every place under each product, as on the page", async () => {
    await draw();
    const { name, rows } = await file();
    expect(name).toBe('forecast-pnl-performance-2026-12-to-2027-11.xlsx');
    expect(rows.slice(rows.indexOf('SOFA'), rows.indexOf('SOFA') + 4)).toEqual(['SOFA', 'Exhibition', 'North', 'South']);
  });

  test("a place's: by its name, not its project's number", async () => {
    await draw('&fdept=11');
    expect(await file()).toMatchObject({ name: 'forecast-pnl-performance-2026-12-to-2027-11-north.xlsx', title: 'Forecast P&L · Performance · North' });
  });

  test("the showrooms': named in the title and under every month, and what is left out", async () => {
    await draw('&fdept=showroom');
    const { name, title, rows, meta, columns } = await file();
    expect([name, title]).toEqual(['forecast-pnl-performance-2026-12-to-2027-11-showroom.xlsx', 'Forecast P&L · Performance · Showroom: North, South']);
    expect(columns).toEqual(['Dec 2026 – Nov 2027', 'Dec 2026'].flatMap((over) => ['North', '%', 'South', '%', 'Total', '%'].map((label) => [over, label])));
    expect(rows).not.toContain('North');
    expect(meta).toContainEqual({ label: 'Not in these figures', value: 'Others: RM 72,000.00 of expenses with no showroom written on them' });
  });
});

describe('any other line', () => {
  test("typed on All departments it is the company's, given out to the places, and holds; over a place's own it asks first", async () => {
    await draw();
    type(`2026-12 ${ADS} amount`, '16000');
    await waitFor(() => expect(sent).toEqual([{ month: '2026-12', line: 'acc:900-A014', cells: { all: { amtSen: 1_600_000 } } }]));
    department('Exhibition');
    expect(pair(`2026-12 ${ADS}`)).toEqual(['4,000.00', '5.0%']);
    expect(box(`2026-12 ${ADS} amount`).title).toBe('Dec 2026. Its part of the figure typed on All departments.');
    type(`2026-12 ${ADS} amount`, '5000');
    department('All departments');
    expect(box(`2026-12 ${ADS} amount`).title).toBe('Dec 2026. Typed for Exhibition, over the figure typed on All departments. Empty the box to take both off.');
    expect(box(`2026-12 ${ADS} amount`).value).toBe('17,000.00');
    type(`2026-12 ${ADS} amount`, '9000');
    expect(asks()).toContain('Exhibition: 5,000.00');
    await reply('Keep theirs');
    expect(box(`2026-12 ${ADS} amount`).value).toBe('17,000.00');
    type(`2026-12 ${ADS} amount`, '9000');
    await reply('Replace them');
    expect(box(`2026-12 ${ADS} amount`).value).toBe('9,000.00');
    await waitFor(() => expect(sent.at(-1)).toEqual({ month: '2026-12', line: 'acc:900-A014', cells: { exhibition: null, all: { amtSen: 900_000 } } }));
  });

  test('one with no figure is typed once Empty lines is on; the deposits, on no product, never are', async () => {
    await draw();
    expect(row('acc:900-N001')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Empty lines' }));
    expect(row('acc:509-0000')).toBeNull();
    type('2026-12 900-N001 · NEW LINE amount', '100');
    await waitFor(() => expect(sent).toEqual([{ month: '2026-12', line: 'acc:900-N001', cells: { all: { amtSen: 10_000 } } }]));
    fireEvent.click(screen.getByRole('switch', { name: 'Empty lines' }));
    expect(pair('2026-12 900-N001 · NEW LINE')).toEqual(['100.00', '0.0%']);
  });

  test('a figure opens the places it adds up, the booked lines of an average under the department they are in', async () => {
    await draw();
    type(`2026-12 ${SOFA}, South amount`, '40000');
    fireEvent.click(within(cellAt('acc:500-0003', '2026-12')).getByRole('button'));
    const panel = () => screen.getAllByRole('table').map((t) => t.closest('tr')?.textContent ?? '').find((t) => t !== '') ?? '';
    expect(panel()).toContain('500-0003 · SOFA · Dec 2026 · forecast · 3 lines');
    expect(panel()).toMatch(/Exhibition500-0003 · SOFAThe orders taken here, averaged over Sep 2026 – Nov 2026\.50,000\.00.*South500-0003 · SOFATyped\.40,000\.00/);
    expect(screen.queryByRole('button', { name: /^Show the lines booked/ })).toBeNull();
    department('Showroom');
    tick('South');
    fireEvent.click(screen.getByRole('button', { name: 'Where RENTAL NORTH, Dec 2026 comes from' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show the lines booked over Sep 2026 – Nov 2026' }));
    await waitFor(() => expect(asked.at(-1)).toBe('/acc-events/departments/lines?view=dept&dbasis=performance&from=2026-09-01&to=2026-11-30&block=expenses&d=showroom&showrooms=11&keys=900-R048'));
  });
});

describe('the lines behind an average, on every figure at one', () => {
  const lines = (at: string) => `/acc-events/departments/lines?${at.replace('&', '&dbasis=performance&from=2026-09-01&to=2026-11-30&')}`;
  const open = (id: string, on: string | null = null) => fireEvent.click(within(cellAt(id, on === null ? '2026-12' : `${on}|2026-12`)).getByRole('button'));
  const pressed = () => screen.queryAllByRole('button', { name: /^Show the / }).map((b) => b.textContent);
  const ORDERS = 'Show the orders of Sep 2026 – Nov 2026';
  const BOOKED = 'Show the lines booked over Sep 2026 – Nov 2026';
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  test("All departments: a product's sales and cost list the orders, any other line what was booked, of the whole company", async () => {
    await draw();
    open('acc:500-0003');
    press(ORDERS);
    await waitFor(() => expect(asked.at(-1)).toBe(lines('view=all&block=tradingIncome&d=all&keys=500-0003%2Corder%3Asofa')));
    expect(screen.getByText(/^· orders of Sep 2026 – Nov 2026, the months averaged/)).toBeTruthy();
    open('acc:601-0001');
    press(ORDERS);
    await waitFor(() => expect(asked.at(-1)).toBe(lines('view=all&block=costOfSales&d=all&keys=601-0001%2Corder%3Amattress%2Corder%3Abedframe%2Corder%3Aservice')));
    open('acc:900-R044');
    press(BOOKED);
    await waitFor(() => expect(asked.at(-1)).toBe(lines('view=all&block=expenses&d=all&keys=900-R044')));
    expect(screen.getByText(/^· booked over Sep 2026 – Nov 2026, the months averaged/)).toBeTruthy();
  });

  test("a place: its own orders; the cost of sales typed there, the orders its share is of; typed, or never sold there, none", async () => {
    await draw();
    type(`2026-12 ${SOFA}, North amount`, '40000');
    type(`2026-12 ${SOFA}, South amount`, '10000');
    department('Showroom');
    open('acc:500-0003', '11');
    expect(pressed()).toEqual([]);
    open('acc:601-0003', '12');
    expect(pressed()).toEqual([]);
    open('acc:601-0003', '11');
    expect(pressed()).toEqual([ORDERS]);
    press(ORDERS);
    await waitFor(() => expect(asked).toContain(lines('view=dept&block=costOfSales&d=showroom&showrooms=11&keys=601-0003%2Corder%3Asofa')));
  });

  test("a product's line the layout has in another block opens no orders; any other opens in the block it stands in", async () => {
    const placed = (...codes: string[]) => codes.map((code) => ({ kind: 'account' as const, code }));
    forecast = { ...forecast, layout: { stored: true, blocks: { ...LAYOUT.blocks, otherIncome: placed('500-0003', '900-R044') } } };
    await draw();
    open('acc:500-0003');
    expect(pressed()).toEqual([]);
    open('acc:900-R044');
    expect(pressed()).toEqual([BOOKED]);
    press(BOOKED);
    await waitFor(() => expect(asked.at(-1)).toBe(lines('view=all&block=otherIncome&d=all&keys=900-R044')));
  });
});

describe("operating and logistics at the month's rate (owner 2026-12-29: 「应该是用percentage的16%， above 400k 14%」)", () => {
  const OPEX = '900-O001';
  const LINE = `${OPEX} · OPERATING`;
  const SET = "the rate under Settings on the Department P&L's Performance.";
  beforeEach(() => {
    forecast = { ...forecast, accounts: [...PLACE_ACCOUNTS, { code: OPEX, name: 'OPERATING', section: 'EXPENSES', type: 'EXPENSE' }] };
    departments = { departments: { ...PLACE_DEPTS, homes: { ...PLACE_DEPTS.homes, [OPEX]: 'others' }, places: { ...PLACES, opex: { code: OPEX, covers: [], rateBp: 1600, above: { sen: 22_000_000, bp: 1400 } } } } };
  });
  const byShowroom = () => ['North', 'South'].map((place) => box(`2026-12 ${LINE}, ${place} amount`).value);

  test('in grey, a share of what each place sells; the second rate once what is typed takes the month above the amount', async () => {
    await draw();
    expect(pair(`2026-12 ${LINE}`)).toEqual(['32,000.00', '15.7%']);
    expect(box(`2026-12 ${LINE} amount`).classList.contains(f.averaged!)).toBe(true);
    expect(box(`2026-12 ${LINE} amount`).title).toBe(`Dec 2026. Operating and logistics at 16% of the month's sales excluding service: ${SET}`);
    expect(screen.getByText(/Operating and logistics go by each place's sales excluding service: Finance's figure on Actual given out by them, else the rate set on the Department P&L, any transport keyed on Actual inside it\./)).toBeTruthy();
    type(`2026-12 ${SOFA}, South amount`, '40000');
    expect([dec(`acc:${OPEX}`), months(`acc:${OPEX}`)[1]]).toEqual(['33,600.00', '32,000.00']);
    department('Showroom');
    expect(byShowroom()).toEqual(['16,800.00', '5,600.00']);
    expect(box(`2026-12 ${LINE}, South amount`).title).toBe(`Dec 2026. Operating and logistics at 14% of its own sales excluding service, the company selling more than RM 220,000 in the month: ${SET}`);
  });

  test("Finance's figure on Actual stands, each place's part by its own sales; what it opens names no booked line", async () => {
    forecast = { ...forecast, months: { '2026-12': { [OPEX]: { amtSen: 4_000_000 } } } };
    await draw();
    expect([dec(`acc:${OPEX}`), months(`acc:${OPEX}`)[1]]).toEqual(['40,000.00', '32,000.00']);
    department('Showroom');
    expect(byShowroom()).toEqual(['24,000.00', '']);
    expect(box(`2026-12 ${LINE}, North amount`).title).toBe("Dec 2026. Its part of what is keyed on Actual, by each place's sales excluding service.");
    fireEvent.click(within(cellAt(`acc:${OPEX}`, '2027-01')).getByRole('button'));
    expect(screen.getAllByText(`Operating and logistics at 16% of its own sales excluding service: ${SET}`)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^Show the lines booked/ })).toBeNull();
  });

  test('a company with no such rate says nothing of it', async () => {
    departments = { departments: PLACE_DEPTS };
    await draw();
    expect([row(`acc:${OPEX}`), screen.queryByText(/Operating and logistics go by/)]).toEqual([null, null]);
  });
});

describe('what Actual has', () => {
  test('a month switched off counts only what is typed, there or here, and the page names it', async () => {
    forecast = { ...forecast, months: { '2026-12': { '601-0003': { bp: 5500 }, '900-A014': { amtSen: 700_000 } }, '2027-01': {} }, autoFill: { '2026-12': false } };
    stored = { '2026-12': { 'acc:500-0003': { 11: { amtSen: 10_000_000 } } } };
    await draw();
    fireEvent.click(screen.getByRole('button', { name: 'About these figures' }));
    expect(screen.getByText(/^The sales typed for each showroom and Exhibition, with Finance's other lines/)).toBeTruthy();
    expect(screen.getByText(/^Auto is off on Actual for Dec 2026: only what is typed counts there/)).toBeTruthy();
    expect([beddingAt(), sofaAt()]).toEqual([['', '', ''], ['', '100,000.00', '']]);
    expect(cellAt('acc:500-0003', '2026-12').title).toBe('The places added up, as typed for each.');
    expect(box(`2026-12 ${SOFA}, North amount`).title).toBe('Dec 2026. Typed.');
    expect([dec('total:tradingIncome'), pair('2026-12 601-0003 · PURCHASE SOFA'), dec('acc:900-A014'), dec('acc:900-R048'), dec('net')]).toEqual(['100,000.00', ['55,000.00', '55.0%'], '7,000.00', '', '38,000.00']);
    expect(months('total:tradingIncome')[1]).toBe('204,000.00');
    expect(figures('acc:900-R048').slice(0, 3)).toEqual(['88,000.00', '', '8,000.00']);
  });
});

test('no Showroom project yet: said, no table; the switch still offers Actual', async () => {
  departments = { departments: null };
  page();
  expect(await screen.findByText('This company has no Showroom project yet, so its forecast has no Performance view.')).toBeTruthy();
  expect(screen.queryByRole('table')).toBeNull();
  expect(within(screen.getByRole('group', { name: 'Forecast view' })).getByRole('button', { name: 'Actual' })).toBeTruthy();
});

test('someone who may not write: the figures and where they are from, no box', async () => {
  auth.write = false;
  stored = { '2026-12': { 'acc:500-0003': { 12: { amtSen: 4_000_000 } } } };
  await draw();
  expect(document.querySelector('table input')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Display' }));
  expect(screen.queryByRole('switch', { name: 'Empty lines' })).toBeNull();
  expect(rowIds().filter((id) => id.startsWith('acc:500-0001'))).toEqual(['acc:500-0001', 'acc:500-0001:exhibition', 'acc:500-0001:11']);
  expect([dec('acc:500-0003:12'), cellAt('acc:500-0003:12', '2026-12').title]).toEqual(['40,000.00', 'Typed.']);
  expect(cellAt('acc:500-0003:11', '2026-12').title).toBe('The orders taken here, averaged over Sep 2026 – Nov 2026.');
});
