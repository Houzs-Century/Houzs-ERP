import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const migrations = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const START = 'CREATE OR REPLACE FUNCTION scm.vp_delivery_rows(';

/** What a delivery must never read on its way to the Venture Portal: who the customer is, where they live,
 *  who served them, what it cost, or a whole row or JSON column that could gain one of these (owner 2027-01-01). */
const FORBIDDEN: ReadonlyArray<[what: string, pattern: RegExp]> = [
  ['a name, phone or email', /debtor|phone|email|contact/i],
  ['an address or postcode', /address|postcode/i],
  ['a signature or a position', /signature|pod_l(at|ng)|accuracy|located_at|geo/i],
  ['who served or delivered', /driver|helper|crew|vehicle|lorry|\bagent\b|salesperson|staff|(created|updated)_by/i],
  ['a note', /\bnotes?\b|remark|description/i],
  ['money', /_sen\b|price|cost|amount|margin/i],
  ['the stale summary', /summary/i],
  ['a whole row', /row_to_json|to_jsonb?\(\s*[a-z]+\s*\)|\b[a-z]+\.\*/i],
  ['a whole JSON column', /\w+\.variants\b(?!\s*->)/],
];
const reads = (sql: string): string[] => FORBIDDEN.filter(([, pattern]) => pattern.test(sql)).map(([what]) => what);

/** The body in force: the newest migration that defines the function, without its comments. */
function deliveryBuilder(): string {
  const newest = readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort()
    .map((f) => readFileSync(join(migrations, f), 'utf8')).filter((sql) => sql.includes(START)).at(-1) ?? '';
  const body = newest.slice(newest.indexOf(START));
  return body.slice(0, body.indexOf('$fn$;')).replace(/--.*$/gm, '');
}

describe('2990`s delivery photos for the Venture Portal read nothing private', () => {
  it('the function that builds them', () => {
    const builder = deliveryBuilder();
    expect(builder).toContain("'homeType'");
    expect(builder).toContain("c.code = '2990'");
    expect(reads(builder)).toEqual([]);
  });

  it.each([
    "'name', a.debtor_name", "'phone', d.phone", "'town', COALESCE(t.city, d.address2)", "'postcode', d.postcode", "'sign', d.signature_data", "'at', d.pod_lat",
    "'driver', d.driver_name", "'by', d.salesperson_id", "'note', i.notes", "'remark', i.variants ->> 'remark'", "'price', i.unit_price_sen",
    "'extra', i.variants ->> 'extraAddonAmountRM'", "'summary', i.variants ->> 'summary'", "'all', i.variants", 'to_jsonb(d)', 'SELECT d.* FROM scm.delivery_orders d',
  ])('would stop %s', (line) => {
    expect(reads(line)).not.toEqual([]);
  });

  it.each(["'seatSize', i.variants ->> 'seatHeight'", "'x', i.variants -> 'x'", "'photoId', md5('vp-delivery-photo:' || k.v)::uuid", "'town', COALESCE(t.city, '')"])(
    'lets %s through', (line) => {
      expect(reads(line)).toEqual([]);
    });
});
