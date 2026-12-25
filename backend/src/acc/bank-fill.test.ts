import { describe, expect, test } from 'vitest';
import { FILL_DAYS, fillOffer, pairAcrossFiles, type FillEarlier } from './bank-fill';

const e = (bookedOn: string, amountSen: number, where = `JE ${bookedOn} ${amountSen}`): FillEarlier => ({ bookedOn, amountSen, where });
const m = (bookedOn: string, amountSen: number) => ({ bookedOn, amountSen });

describe('pairAcrossFiles — a statement PDF against the CSV export of the same days', () => {
  test('the same day and amount is the same movement, one to one', () => {
    const r = pairAcrossFiles([e('2026-08-03', 728448)], [m('2026-08-03', 728448), m('2026-08-03', 728448)]);
    expect(r.where).toEqual(['JE 2026-08-03 728448', null]);
    expect(r.unused).toEqual([]);
  });

  test(`an amount a few days apart is the same movement, the nearest day first, never more than ${FILL_DAYS} days`, () => {
    const earlier = [e('2026-08-01', 50000, 'far'), e('2026-08-09', 50000, 'near')];
    expect(pairAcrossFiles(earlier, [m('2026-08-10', 50000)]).where).toEqual(['near']);
    expect(pairAcrossFiles([e('2026-08-01', 50000)], [m('2026-08-05', 50000)]).where).toEqual([null]);
  });

  test('a card payout the export prints net of its charge pairs with the credit and the charge the PDF prints', () => {
    const r = pairAcrossFiles([e('2026-08-09', 87106, 'aug.csv')], [m('2026-08-09', 87500), m('2026-08-09', -394)]);
    expect(r.where).toEqual(['aug.csv', 'aug.csv']);
    expect(r.unused).toEqual([]);
  });

  test('what the export lacks stays to add, and what only the export holds is named', () => {
    const r = pairAcrossFiles(
      [e('2026-08-03', 728448), e('2026-08-12', -2500), e('2026-08-20', 12345)],
      [m('2026-08-03', 728448), m('2026-08-12', -2500), m('2026-08-31', 500000)],
    );
    expect(r.where).toEqual(['JE 2026-08-03 728448', 'JE 2026-08-12 -2500', null]);
    expect(r.unused).toEqual([2]);
  });

  test('a day whose leftovers do not add up pairs nothing', () => {
    const r = pairAcrossFiles([e('2026-08-09', 87106)], [m('2026-08-09', 87500), m('2026-08-09', -400)]);
    expect(r.where).toEqual([null, null]);
    expect(r.unused).toEqual([0]);
  });
});

describe('fillOffer', () => {
  test('lists the movements to add and the other file\'s ones inside these days, and says so in a sentence', () => {
    const incoming = [
      { bookedOn: '2026-08-03', amountSen: 728448, description: 'CR/CARD SALES' },
      { bookedOn: '2026-08-31', amountSen: 500000, description: 'CR/CARD SALES' },
    ];
    const theirs = [
      { bookedOn: '2026-08-03', amountSen: 728448, description: 'CR/CARD SALES' },
      { bookedOn: '2026-08-20', amountSen: 12345, description: 'TRANSFER' },
      { bookedOn: '2026-07-30', amountSen: 999, description: 'BEFORE THESE DAYS' },
    ];
    const r = fillOffer({
      kind: 'PDF', files: ['aug.csv'], incoming, recorded: ['JE 1', null], theirs, unused: [1, 2],
      periodFrom: '2026-08-01', periodTo: '2026-08-31',
    });
    expect(r.error).toBe('mixed_sources');
    expect(r.fill).toEqual({
      kind: 'PDF', files: ['aug.csv'], movements: 2, alreadyIn: 1,
      add: [incoming[1]], onlyOnOther: [theirs[1]],
    });
    expect(r.message).toMatch(/^aug\.csv already covers these days from a CSV export\. 1 of this file's 2 movements are in already; one is not: 2026-08-31 RM 5,000\.00 CR\/CARD SALES\. Confirm to add only that one/);
  });

  test('a file the other kind already holds whole has nothing to add', () => {
    const r = fillOffer({
      kind: 'CSV', files: ['a.pdf', 'b.pdf'], incoming: [{ bookedOn: '2026-08-03', amountSen: 1, description: 'X' }],
      recorded: ['JE 1'], theirs: [], unused: [], periodFrom: '2026-08-01', periodTo: '2026-08-31',
    });
    expect(r.fill.add).toEqual([]);
    expect(r.message).toBe('a.pdf, b.pdf already cover these days from statement PDFs. 1 of this file\'s 1 movements are in already; nothing is missing.');
  });
});
