/* What the Forecast P&L asks before a change on All departments takes what departments typed (owner 2026-12-23,
   asked 「在 All 填的数会盖掉部门自己填的数，要先跳提醒吗？」: 「加提醒」): each department that typed on the line, in the
   columns' order, its RM or its % as typed; then what happens to them. When it asks, and that nothing changes until
   it is answered, is ForecastActualDepartments, ForecastPerformance and ForecastBeside.test.tsx. */
import { describe, expect, test } from 'vitest';
import { replaceQuestion, type Replacing } from './forecastReplaceAsk';

const change = (over: Partial<Replacing>): Replacing => ({
  line: '900-S001 · SALARY', month: '2027-02', by: { amtSen: 14_000_000 },
  columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'operation', label: 'Operation' }, { key: 'ga', label: 'G&A' }],
  theirs: { ga: { bp: 450 }, operation: { amtSen: -5_000_000 } },
  ...over,
});

describe('the question on All departments', () => {
  test("names the line, the month, each department's own figure and what is typed", () => {
    expect(replaceQuestion(change({}))).toEqual({
      title: "Replace the departments' own figures?",
      message: '900-S001 · SALARY, Feb 2027\n\nOperation: (50,000.00)\nG&A: 4.5%\n\n140,000.00 typed on All departments takes their place, shared out to the departments by their usual share.',
      confirmLabel: 'Replace them', cancelLabel: 'Keep theirs', danger: true, mustPick: true,
    });
    expect(replaceQuestion(change({ by: { bp: 1234 } })).message).toContain('\n\n12.34% typed on All departments takes their place');
  });

  test('emptied, and typed for a supplier, it says what happens then', () => {
    const emptied = replaceQuestion(change({ by: null }));
    expect([emptied.title, emptied.confirmLabel]).toEqual(["Clear the departments' own figures?", 'Clear them']);
    expect(emptied.message).toMatch(/Emptying the box on All departments takes these off too\.$/);
    const supplier = replaceQuestion(change({ by: 'supplier' }));
    expect([supplier.title, supplier.confirmLabel]).toEqual(["Replace the departments' own figures?", 'Replace them']);
    expect(supplier.message).toMatch(/With a supplier typed, the line is its suppliers added up and these no longer count\.$/);
  });

  test('a department the columns no longer have is named by its key', () => {
    expect(replaceQuestion(change({ theirs: { showroom: { amtSen: 100 }, ga: { amtSen: 200 } } })).message).toContain('\n\nG&A: 2.00\nshowroom: 1.00\n\n');
  });
});
