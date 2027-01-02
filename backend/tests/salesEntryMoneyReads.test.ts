import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = (file: string) => readFileSync(resolve(__dirname, '..', 'src', file), 'utf8');

describe('sales_entries.amount and deposit_amount read as numbers whether stored approximate or exact', () => {
  const files = ['routes/sales.ts', 'services/eventPnlBatch.ts', 'services/showroomMonths.ts', 'services/projectCostRates.ts',
    'services/projectFinanceLines.ts', 'services/projects.ts'];
  const selects = files.flatMap((file) =>
    [...source(file).matchAll(/`(SELECT[^`]*?)\bFROM sales_entries\b/g)].map((m) => ({ file, list: m[1] })));

  it('finds the raw reads', () => { expect(selects.length).toBeGreaterThanOrEqual(8); });

  it.each(selects)('$file casts every ringgit column it names: $list', ({ list }) => {
    const bare = list
      .replace(/CAST\((?:COALESCE\(SUM\()?(?:s\.)?(?:deposit_)?amount(?:\), 0\))? AS DOUBLE PRECISION\)/g, '')
      .replace(/\b(?:AS|as) (?:total_)?amount\b/g, '');
    expect(bare).not.toMatch(/\b(?:deposit_)?amount\b/);
  });

  it('the two whole-row reads convert both columns', () => {
    const text = source('routes/sales.ts');
    expect(text).toContain('const ENTRY_MONEY = ["amount", "deposit_amount"] as const;');
    expect(text.match(/exactMoneyRow\(\w+(?: as Record<string, unknown>)?, ENTRY_MONEY\)/g)).toHaveLength(2);
    expect(text.match(/`SELECT s\.\*,/g)).toHaveLength(2);
  });

  it('the Drizzle columns map an exact value to a number without cutting the cents', () => {
    const table = source('db/schema.pg.ts').split('export const sales_entries = pgTable(')[1].split('export const ')[0];
    expect(table).toContain('amount: numeric("amount", { precision: 14, scale: 2, mode: "number" }).notNull(),');
    expect(table).toContain('deposit_amount: numeric("deposit_amount", { precision: 14, scale: 2, mode: "number" }),');
  });
});
