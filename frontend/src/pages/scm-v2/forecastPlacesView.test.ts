/* What the Forecast's Performance view says of a company told apart by place (owner 2026-12-28), with made-up figures. Pinned:
   where a line may be typed — the sales on a product's line, for a place that sells, any other line anywhere; what each % is
   of; what a sales figure says, typed or at its average, and what typing does to it, in a month kept to what is typed too;
   what a cost or any other line says: typed here, on All departments or on Actual, or its average, operating and logistics
   the month's rate (owner 2026-12-29); what showrooms added up say; what the bar says of each choice; the months switched off, named. */
import { describe, expect, test } from 'vitest';
import { typedOn, type ForecastAccount, type ForecastPlaces, type TypedLine } from '../../vendor/shared/forecast-pnl';
import { placeSalesCodes } from '../../vendor/shared/forecast-places';
import type { ActualLine } from './forecastActualView';
import { ALL_DEPARTMENTS, departmentHint } from './forecastPerformanceView';
import { PLACES, PLACE_ACCOUNTS, PLACE_DEPTS } from './forecastPlaces.testutil';
import { actualHint, addedSay, isAveraged, isOpex, keptToTyped, mayType, onItsSales, pctOfWhat, placeHint, placeSays, showroomsSay } from './forecastPlacesView';

const account = (code: string): ForecastAccount => PLACE_ACCOUNTS.find((a) => a.code === code)!;
const [SOFA, DEPOSITS, GOODS, ADS] = ['500-0003', '509-0000', '601-0003', '900-A014'].map(account) as [ForecastAccount, ForecastAccount, ForecastAccount, ForecastAccount];
const OVER = 'Sep 2026 – Nov 2026';
const line = (over: Partial<ActualLine>): ActualLine =>
  ({ code: 'x', name: 'x', section: 'x', block: 'expenses', amountSen: 100, bp: null, basisSen: 0, keyed: 'average', bySupplier: [], typed: null, systemSen: 0, ...over });
const says = (over: Partial<Parameters<typeof placeSays>[0]>): string =>
  placeSays({ line: line({}), account: ADS, on: '11', cells: {}, onActual: {}, typedAt: new Set(), auto: true, over: OVER, columns: PLACE_DEPTS.columns, canType: true, places: PLACES, companySen: 0, ...over });
const TYPED = { typed: 'amount', systemSen: 30_000 } as const;

test('the sales are typed on a product’s line, for a place that sells; any other line for any column or the company', () => {
  const products = placeSalesCodes(PLACES);
  const at = (a: ForecastAccount) => [ALL_DEPARTMENTS, 'exhibition', '12', 'others', 'ga'].map((on) => mayType(a, on, PLACES, products));
  expect(at(SOFA)).toEqual([false, true, true, false, false]);
  expect(at(DEPOSITS)).toEqual([false, false, false, false, false]);
  expect([at(GOODS), at(ADS)]).toEqual([Array(5).fill(true), Array(5).fill(true)]);
  expect([SOFA, GOODS, ADS].map((a) => mayType(a, 'showroom', PLACES, products))).toEqual([false, false, false]);
});

test('a % is of the place’s own sales, a purchase line’s of the product’s there; elsewhere of the company’s', () => {
  const at = (a: ForecastAccount) => ['11', 'showroom', ALL_DEPARTMENTS, 'others'].map((on) => pctOfWhat(a, on, PLACES));
  expect(at(ADS)).toEqual(['% of its own sales', '% of its own sales', null, "% of the company's sales"]);
  expect(at(GOODS)).toEqual([...Array(2).fill('% of the sales of the product here: 500-0003'), ...Array(2).fill("% of the product's sales: 500-0003")]);
});

test('showrooms added up: which they are, and whose sales or whose figure is typed', () => {
  const units = [{ key: '11', label: 'North' }, { key: '12', label: 'South' }];
  const say = (account: ForecastAccount, cells: TypedLine, typedAt: string[]) => showroomsSay({ account, of: units, cells, typedAt: new Set(typedAt), over: OVER });
  expect(say(SOFA, {}, ['exhibition'])).toBe(`North + South, added up: the orders taken at each, averaged over ${OVER}.`);
  expect(say(SOFA, {}, ['12'])).toBe(`North + South, added up: as typed for South; the orders taken at any other, averaged over ${OVER}.`);
  expect(say(SOFA, {}, ['11', '12'])).toBe('North + South, added up: as typed for North, South.');
  expect(say(ADS, { ga: { amtSen: 1 } }, ['11'])).toBe('North + South, added up.');
  expect(say(ADS, { 11: { bp: 1 } }, [])).toBe('North + South, added up: as typed for North; any other as it stands.');
});

describe('a sales figure', () => {
  const sofa = (over: Partial<Parameters<typeof placeSays>[0]>) => says({ account: SOFA, ...over });

  test('at a place: its orders’ average, or typed, and what typing does', () => {
    expect(sofa({})).toBe(`The orders taken here, averaged over ${OVER}. Once any sales are typed here for the month, only what is typed counts here.`);
    expect(sofa({ line: line(TYPED) })).toBe('Typed. With no sales typed here for the month, they are back at their 3-month average.');
    expect([sofa({ canType: false }), sofa({ line: line(TYPED), canType: false })]).toEqual([`The orders taken here, averaged over ${OVER}.`, 'Typed.']);
  });

  test('in a month switched off on Actual one place typed is enough to leave every average out', () => {
    expect(sofa({ auto: false })).toBe(`The orders taken here, averaged over ${OVER}. Once any place's sales are typed for the month, only what is typed counts: Auto is off on Actual.`);
    expect(sofa({ auto: false, line: line(TYPED) })).toBe('Typed.');
  });

  test('on All departments: whose is typed, and that the others stand at their averages', () => {
    const all = (over: Partial<Parameters<typeof placeSays>[0]>) => sofa({ on: ALL_DEPARTMENTS, ...over });
    expect(all({})).toBe(`The places added up: the orders taken at each, averaged over ${OVER}.`);
    expect(all({ typedAt: new Set(['12', 'exhibition']) })).toBe(`The places added up: as typed for Exhibition, South; the orders taken at any other, averaged over ${OVER}.`);
    expect(all({ typedAt: new Set(['12']), auto: false })).toBe('The places added up, as typed for each.');
  });
});

describe('any other figure', () => {
  test('typed: here, for single places, or over the company’s; and what an emptied box goes back to', () => {
    const both: TypedLine = { all: { amtSen: 1 }, 11: { bp: 2 } };
    expect(says({ line: line(TYPED) })).toBe('Typed. Empty the box to go back to 300.00.');
    expect(says({ line: line({ ...TYPED, systemSen: 0 }) })).toBe('Typed. Empty the box to take it off.');
    expect(says({ line: line(TYPED), canType: false })).toBe('Typed, over 300.00.');
    const all = { on: ALL_DEPARTMENTS, line: line(TYPED) };
    expect(says({ ...all, cells: { 11: { bp: 2 }, ga: { amtSen: 1 } } })).toBe('Typed for North, G&A. Empty the box to go back to 300.00.');
    expect(says({ ...all, cells: { all: { amtSen: 1 } } })).toBe('Typed. Empty the box to go back to 300.00.');
    expect(says({ ...all, cells: both })).toBe('Typed for North, over the figure typed on All departments. Empty the box to take both off.');
    expect(says({ ...all, cells: both, canType: false })).toBe('Typed for North, over the figure typed on All departments.');
    expect(says({ on: '12', cells: both })).toBe('Its part of the figure typed on All departments.');
  });

  test('not typed: its average, the cost of what is typed for a product, or what Actual has', () => {
    const usual = `Its monthly average over ${OVER}, not keyed on Actual.`;
    const typedAt = new Set(['12']);
    expect([says({}), says({ typedAt }), says({ account: GOODS }), says({ account: GOODS, typedAt })]).toEqual([usual, usual, usual, usual]);
    expect(says({ account: GOODS, on: '12', typedAt })).toBe(`The cost of the sales typed here for the product, at the share of its sales it was over ${OVER}.`);
    expect(says({ account: GOODS, on: ALL_DEPARTMENTS, typedAt }))
      .toBe(`The places added up: the cost of the sales typed, at the share of them it was over ${OVER}; any other place's monthly average.`);
    const keyed = line({ keyed: 'percent' });
    expect(says({ line: keyed })).toBe(`Its part of what is keyed on Actual, by each one's usual share over ${OVER}.`);
    expect(says({ line: keyed, account: GOODS })).toBe("Its part of what is keyed on Actual, by each place's sales of the product.");
    expect(says({ line: keyed, onActual: { 11: { amtSen: 1 } } })).toBe('As keyed on Actual for this department.');
    expect([says({ line: keyed, on: ALL_DEPARTMENTS }), says({ line: line({ keyed: 'suppliers' }), on: ALL_DEPARTMENTS })]).toEqual(['As keyed on Actual.', 'As keyed on Actual, for its suppliers.']);
  });

  test("operating and logistics: the month's rate and, at the second one, why; keyed on Actual, its part by its own sales", () => {
    const places: ForecastPlaces = { ...PLACES, opex: { code: ADS.code, covers: [], rateBp: 1600, above: { sen: 40_000_000, bp: 1400 } } };
    const opex = (over: Partial<Parameters<typeof placeSays>[0]>) => says({ places, ...over });
    const SET = "the rate under Settings on the Department P&L's Performance.";
    expect([isOpex(ADS, places), isOpex(GOODS, places), isOpex(ADS, PLACES)]).toEqual([true, false, false]);
    expect(opex({ companySen: 40_000_000 })).toBe(`Operating and logistics at 16% of its own sales excluding service: ${SET}`);
    expect(opex({ companySen: 40_000_001 })).toBe(`Operating and logistics at 14% of its own sales excluding service, the company selling more than RM 400,000 in the month: ${SET}`);
    expect(opex({ companySen: 40_000_000, on: ALL_DEPARTMENTS })).toBe(`Operating and logistics at 16% of the month's sales excluding service: ${SET}`);
    expect(opex({ line: line({ keyed: 'amount' }) })).toBe("Its part of what is keyed on Actual, by each place's sales excluding service.");
    expect([opex({ line: line(TYPED) }), opex({ cells: { all: { amtSen: 1 } } }), opex({ account: GOODS })])
      .toEqual([says({ line: line(TYPED) }), says({ cells: { all: { amtSen: 1 } } }), says({ account: GOODS })]);
  });

  test('it stands at an average only while nothing is typed on All departments over it', () => {
    const typed = { '2026-12': { 'acc:900-A014': { all: { amtSen: 1 } } } };
    expect([isAveraged(line({}), {}), isAveraged(line({ keyed: 'percent' }), {}), isAveraged(line({}), typedOn(typed, '2026-12', 'acc:900-A014')), isAveraged(undefined, {})]).toEqual([true, false, false, false]);
  });
});

test('what the department bar says of the choice, to someone who may type and to someone who may not', () => {
  const [all, place, others, ga, showrooms] = [ALL_DEPARTMENTS, '11', 'others', 'ga', 'showroom'].map((on) => [placeHint(on, PLACES, true), placeHint(on, PLACES, false)]);
  expect(showrooms).toEqual([
    'The showrooms ticked, side by side in every month, then their Total. Type each one’s figures in its own column; tick one alone for its page. A showroom’s % is of its own sales.',
    'The showrooms ticked, side by side in every month, then their Total. A showroom’s % is of its own sales.',
  ]);
  expect(all).toEqual([
    "All departments is the places and departments added up. Type each place's sales under the product's line; any other figure typed here is the company's, given out to them.",
    'The company: its places and departments added up.',
  ]);
  expect(place).toEqual([
    'Typed for this place only: it sells what is typed here, or its 3-month average while nothing is. Every % is of its own sales.',
    'Its own sales, its part of every line and what it pays the other departments. Every % is of its own sales.',
  ]);
  expect(others).toEqual(["What names no place. Typed for it only. Every % is of the company's sales.", "What names no place. Every % is of the company's sales."]);
  expect(ga![0]).toBe('Typed for this department only.');
});

/* Owner 2026-12-29: 「Actual forecast 没有each showroom」. */
test('on Actual: a place has its part of the company’s figures, its sales those of its own orders; any other department reads as it did', () => {
  const PART = "Its part of the company's figures: its sales follow the orders typed for it on Performance, and every % is of its own sales.";
  for (const on of ['exhibition', '11']) expect([actualHint(on, PLACES, true), actualHint(on, PLACES, false)]).toEqual([`Typed for this place only. ${PART}`, PART]);
  for (const on of ['showroom', 'others']) expect(actualHint(on, PLACES, true)).toBe(placeHint(on, PLACES, true));
  for (const on of [ALL_DEPARTMENTS, 'ga']) expect(actualHint(on, PLACES, true)).toBe(departmentHint(on, true));
  expect(actualHint('showroom', null, true)).toBe(departmentHint('showroom', true));
});

test('on Actual, showrooms added up say whose is typed; a % is of its own sales at a place that sells and on their sum', () => {
  const units = [{ key: '11', label: 'North' }, { key: '12', label: 'South' }];
  expect([addedSay(units, () => false), addedSay(units, (key) => key === '12'), addedSay(units, () => true)])
    .toEqual(['North + South, added up.', 'North + South, added up: as typed for South; any other as it stands.', 'North + South, added up: as typed for North, South.']);
  expect(['exhibition', '11', 'showroom', 'others', 'ga', ALL_DEPARTMENTS].map((on) => onItsSales(on, PLACES))).toEqual([true, true, true, false, false, false]);
});

test('the months switched off on Actual are named; none, nothing said', () => {
  expect(keptToTyped(['2026-12', '2027-01'], { '2027-01': true })).toBeNull();
  expect(keptToTyped(['2026-12', '2027-01', '2027-02'], { '2026-12': false, '2027-02': false, '2027-03': false }))
    .toBe("Auto is off on Actual for Dec 2026, Feb 2027: only what is typed counts there, on Actual or here. Their sales stand at the averages until any place's are typed.");
});
