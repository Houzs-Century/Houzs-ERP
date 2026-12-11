import { describe, expect, it } from 'vitest';
import { conditionToken, serverConditionCols } from './dataTableConditionFilters';

const NOW = Date.UTC(2026, 11, 10, 4, 0, 0);

describe('serverConditionCols: what a server-paged list sends in `cols`', () => {
  it('sends every condition, a quick range as the days it means today, and no ticked values', () => {
    const cols = serverConditionCols({
      do_number: [conditionToken({ kind: 'docFind', q: '2612-266' })],
      do_date: [conditionToken({ kind: 'preset', preset: 'thisMonth' })],
      debtor_name: ['Alice Tan'],
    }, [], NOW);
    expect(cols).toEqual({
      do_number: [conditionToken({ kind: 'docFind', q: '2612-266' })],
      do_date: [conditionToken({ kind: 'dateRange', from: '2026-12-01', to: '2026-12-31' })],
    });
  });
  it('leaves out the columns the list sends another way, and is undefined when nothing is left', () => {
    expect(serverConditionCols({ invoice_date: [conditionToken({ kind: 'preset', preset: 'today' })] }, ['invoice_date'], NOW)).toBeUndefined();
    expect(serverConditionCols({}, [], NOW)).toBeUndefined();
  });
});
