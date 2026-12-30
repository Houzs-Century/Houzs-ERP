/* The Department P&L's columns and the charges between them (owner 2026-12-03: All has
   the Overall P&L's accounts, a column per department). Figures are made up.
     • the columns: the company's departments, Setup & dismantle right after Logistics;
     • the fair transport goes whole to Setup & dismantle, whichever department booked it;
     • so does the income billed for setup and dismantle, where the company has the branch
       (owner 2026-12-08: 「放 Setup & dismantle」), else it stays in Logistics;
     • each charge is a row of its own: - in the department paying, + in the one paid,
       so every charge comes out even across the columns (the Total). */

import { describe, expect, test } from 'vitest';
import { chargesOf } from './department-charges';
import { betweenCells, betweenRows, columnPart, partColumn, planColumns, type DeptColumn } from './department-columns';

describe('the columns', () => {
  test("Houzs: Setup & dismantle sits after Logistics; without the branch, or for 2990, it is not there", () => {
    expect(planColumns(['exhibition', 'operation', 'logistics', 'ga'], true)).toEqual(['exhibition', 'operation', 'logistics', 'setupDismantle', 'ga']);
    expect(planColumns(['exhibition', 'operation', 'logistics', 'ga'], false)).toEqual(['exhibition', 'operation', 'logistics', 'ga']);
    expect(planColumns(['showroom', 'ga'], true)).toEqual(['showroom', 'ga']);
  });

  test('a fair transport expense goes whole to Setup & dismantle; any other line is each column\'s own part', () => {
    const moved = new Set(['900-T031']);
    const cells = { exhibition: 1_500, ga: 200 };
    expect(columnPart('setupDismantle', 'expenses', { code: '900-T031', cells }, moved)).toBe(1_700);
    expect(columnPart('exhibition', 'expenses', { code: '900-T031', cells }, moved)).toBe(0);
    expect(columnPart('ga', 'expenses', { code: '900-T031', cells }, moved)).toBe(0);
    expect(columnPart('exhibition', 'expenses', { code: '900-B003', cells }, moved)).toBe(1_500);
    expect(columnPart('setupDismantle', 'expenses', { code: '900-B003', cells }, moved)).toBe(0);
    expect(columnPart('exhibition', 'otherIncome', { code: '900-T031', cells }, moved)).toBe(1_500);
  });

  test("an income line's setup and dismantle part is Setup & dismantle's where the company has the branch, else Logistics'", () => {
    const line = { code: '590-0000', cells: { logistics: 12_000, ga: 500 }, setup: { logistics: 12_000 } };
    const branch = new Set(['900-T031']);
    expect(columnPart('setupDismantle', 'otherIncome', line, branch)).toBe(12_000);
    expect(columnPart('logistics', 'otherIncome', line, branch)).toBe(0);
    expect(columnPart('ga', 'otherIncome', line, branch)).toBe(500);
    expect(partColumn({ dept: 'logistics', setup: true }, branch)).toBe('setupDismantle');
    expect(partColumn({ dept: 'ga', setup: false }, branch)).toBe('ga');

    const none = new Set<string>();
    expect(columnPart('logistics', 'otherIncome', line, none)).toBe(12_000);
    expect(columnPart('setupDismantle', 'otherIncome', line, none)).toBe(0);
    expect(partColumn({ dept: 'logistics', setup: true }, none)).toBe('logistics');
  });
});

describe('the charges between departments', () => {
  const rates = { gaBp: 500, operationBp: 700, logisticsBp: 300, setupDismantleBp: 100, merchandiseBp: 200 };
  const base = new Map([['2026-09', 100_000], ['2026-10', 50_000]]);
  const all = { ga: true, operation: true, logistics: true, setupDismantle: true };
  const charges = chargesOf({ months: ['2026-09', '2026-10'], base, rates, payees: all, basis: 'actual', opexBp: new Map() });
  const rows = betweenRows({ charges, rates, selling: 'exhibition', trips: new Map([['2026-09', 2_500], ['2026-10', 0]]) });

  test('who pays whom, at what rate, month by month; a month with nothing is left out', () => {
    expect(rows.map((r) => [r.id, r.payer, r.payee, r.bp, r.months])).toEqual([
      ['charge:ga', 'exhibition', 'ga', 500, { '2026-09': 5_000, '2026-10': 2_500 }],
      ['charge:operation', 'exhibition', 'operation', 700, { '2026-09': 7_000, '2026-10': 3_500 }],
      ['charge:logistics', 'operation', 'logistics', 300, { '2026-09': 3_000, '2026-10': 1_500 }],
      ['charge:setupDismantle', 'exhibition', 'setupDismantle', 100, { '2026-09': 1_000, '2026-10': 500 }],
      ['charge:trips', 'setupDismantle', 'logistics', null, { '2026-09': 2_500 }],
    ]);
    expect(rows[0]!.label).toBe('G&A — 5% of sales excluding service');
    expect(rows[2]!.label).toBe('Logistics — 3% of sales excluding service, from Operation');
  });

  test('- in the department paying, + in the one paid, nothing elsewhere: every charge comes out even', () => {
    const columns: DeptColumn[] = ['exhibition', 'operation', 'logistics', 'setupDismantle', 'ga'];
    expect(betweenCells(rows[1]!, 'exhibition')).toEqual({ '2026-09': -7_000, '2026-10': -3_500 });
    expect(betweenCells(rows[1]!, 'operation')).toEqual({ '2026-09': 7_000, '2026-10': 3_500 });
    expect(betweenCells(rows[1]!, 'ga')).toBeNull();
    for (const row of rows) {
      for (const m of ['2026-09', '2026-10']) {
        expect(columns.reduce((sum, k) => sum + (betweenCells(row, k)?.[m] ?? 0), 0), `${row.id} ${m}`).toBe(0);
      }
    }
  });

  test('2990 (Showroom and G&A) pays G&A only; no trips without Setup & dismantle', () => {
    const only = chargesOf({ months: ['2026-09'], base, rates: { ...rates, gaBp: 800 }, payees: { ga: true, operation: false, logistics: false, setupDismantle: false }, basis: 'actual', opexBp: new Map() });
    expect(betweenRows({ charges: only, rates: { ...rates, gaBp: 800 }, selling: 'showroom', trips: null }).map((r) => [r.id, r.payer, r.payee, r.months]))
      .toEqual([['charge:ga', 'showroom', 'ga', { '2026-09': 8_000 }]]);
  });
});
