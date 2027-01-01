import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const migrations = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const START = 'CREATE OR REPLACE FUNCTION scm.vp_build_retail(';

/** What 2990's price list must never read on its way to the Venture Portal: a cost, a
 *  supplier, or a whole row or JSON column that could gain one (owner 2027-01-01). */
const FORBIDDEN: ReadonlyArray<[what: string, pattern: RegExp]> = [
  ['a cost column', /cost/i],
  ['the office price columns, which hold cost', /\b(base_price_sen|price1_sen)\b/],
  ['priceSen read out of a seat height or an option, which is its cost', /->>?\s*'priceSen'|#>>?\s*(?:'\{[^']*|ARRAY\[[^\]]*)\bpriceSen\b/],
  ['a fabric`s price per metre', /(?<![a-z_])price_sen\b/],
  ['Houzs`s cost sets', /\bsofa_combo_pricing\b|(?<![a-z_])prices_by_height\b/],
  ['a supplier', /supplier/i],
  ['a whole row', /row_to_json|to_jsonb?\(\s*[a-z]+\s*\)/i],
  ['a whole JSON column', /'\w+',\s*\w+\.(seat_height_prices|pos_tier_prices|tier_prices|config|option_groups|compartment_prices|gifts|eligible|target)\b/],
  ['a customer, an order, a voucher code or a staff name', /customer|sales_order|pwp_codes|\bcreated_by|\bupdated_by|\bstaff\b/i],
];
const reads = (sql: string): string[] => FORBIDDEN.filter(([, pattern]) => pattern.test(sql)).map(([what]) => what);

/** The body in force: the newest migration that defines the function, without its comments. */
function priceListBuilder(): string {
  const newest = readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort()
    .map((f) => readFileSync(join(migrations, f), 'utf8')).filter((sql) => sql.includes(START)).at(-1) ?? '';
  const body = newest.slice(newest.indexOf(START));
  return body.slice(0, body.indexOf('$fn$;')).replace(/--.*$/gm, '');
}

describe('2990`s price list for the Venture Portal reads no cost', () => {
  it('the function that builds it', () => {
    const builder = priceListBuilder();
    expect(builder).toContain("'levelPrices'");
    expect(builder).toContain("c.code = '2990'");
    expect(reads(builder)).toEqual([]);
  });

  it.each([
    "'priceSen', p.cost_price_sen",
    "'priceSen', p.base_price_sen",
    "'priceSen', s.e -> 'priceSen'",
    "'priceSen', s.e ->> 'priceSen'",
    "'priceSen', (p.pos_tier_prices #>> '{PRICE_4,priceSen}')",
    "'priceSen', p.pos_tier_prices #> ARRAY[lv.level, 'priceSen']",
    "'priceSen', t.price_sen",
    "'pricesSen', k.prices_by_height FROM scm.sofa_combo_pricing k",
    "'madeBy', t.supplier_code",
    'to_jsonb(p)',
    "'eligible', f.eligible",
    "'by', r.created_by",
    'FROM scm.pwp_codes v',
    "'seatPrices', p.seat_height_prices",
  ])('would stop %s', (line) => {
    expect(reads(line)).not.toEqual([]);
  });

  it.each(["'priceSen', p.sell_price_sen", "'priceSen', s.e -> 'sellingPriceSen'", "'pwpPriceSen', p.pwp_price_sen", "'pricesSen', k.selling_prices_by_height", 'to_jsonb(a.selling_price_sen)'])(
    'lets %s through', (line) => {
      expect(reads(line)).toEqual([]);
    });
});
