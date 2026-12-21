import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { buildItemRow } from '../src/scm/lib/si-from-do';

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('a typed line cost is taken only from someone who may see cost (review 2026-12-16)', () => {
  test('sales invoice line: the typed cost is dropped for a person who is not finance', () => {
    const it = { itemCode: 'ZZTEST-1', qty: 2, unitPriceSen: 1000, unitCostSen: 600 };
    expect(buildItemRow('si-1', it, 0, false)).toMatchObject({ unit_cost_sen: 0, line_cost_sen: 0 });
    expect(buildItemRow('si-1', it, 0, true)).toMatchObject({ unit_cost_sen: 600, line_cost_sen: 1200 });
  });

  test('every request-fed caller asks canViewScmFinance; server-built lines pass their own cost', () => {
    const si = src('../src/scm/routes/sales-invoices.ts');
    expect(si).toContain('buildItemRow(h.id, it, lineNo, canViewScmFinance(c))');
    expect(si).toContain('buildItemRow(id, it, nextLineNo, canViewScmFinance(c))');
    const dr = src('../src/scm/routes/delivery-returns.ts');
    expect(dr).toContain('buildItemRow(h.id, it, sourceCostByDoItem, canViewScmFinance(c))');
    expect(dr).toContain('activeCompanyId(c) ?? null), canViewScmFinance(c));');
    expect(dr).toContain("costTypedByFinance ? Number(it.unitCostSen ?? 0) : 0");
  });
});
