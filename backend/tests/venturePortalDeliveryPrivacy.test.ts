import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const migrations = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const START = 'CREATE OR REPLACE FUNCTION scm.vp_delivery_rows(';

/** Everything 2990's deliveries may be built from. A name, phone, address, price, driver or note is not here,
 *  so a builder that starts to read one stops the merge (owner 2027-01-01). */
const TABLES = [
  'public.companies', 'scm.delivery_orders', 'scm.delivery_order_items', 'scm.mfg_products', 'scm.product_models',
  'scm.mfg_sales_order_items', 'scm.my_localities', 'scm.venture_portal_delivery_state',
];
const COLUMNS = [
  'id', 'company_id', 'do_number', 'status', 'delivered_at', 'city', 'building_type', 'pod_photo_keys', 'pod_r2_key',
  'delivery_order_id', 'so_item_id', 'item_code', 'item_group', 'qty', 'line_no', 'created_at', 'variants',
  'code', 'model_id', 'model_code', 'doc_no',
  'sent_digest', 'sent_at', 'last_digest', 'last_outcome', 'last_error', 'last_attempt_at', 'attempts',
  'k', 'v', 'o', 'keys', 'lines', 'photos', 'state', 'digest', 'body',
];
const VARIANT_KEYS = ['buildKey', 'cellIndex', 'x', 'y', 'rot', 'seatHeight', 'depth', 'fabricCode', 'colourLabel', 'legHeight', 'sofaLegHeight', 'specials'];
/** For what the lists cannot see: a column read without its table, a whole row, a JSON path. */
const PRIVATE = /\w*(?:debtor|customer|phone|email|address|postcode|signature|driver|salesperson|agent|note|remark|description|price|cost|amount|_sen\b)\w*|row_to_json|to_jsonb?\(\s*\w+\s*\)|#>/gi;

function notListed(sql: string): string[] {
  const code = sql.replace(/'[^']*'/g, "''");
  const dotted = [...code.matchAll(/\b(\w+)\.(\w+|\*)/g)].map(([whole, of, column]) => ({ whole, column, table: of === 'scm' || of === 'public' }));
  const variants = [...sql.matchAll(/\bvariants\b(?:\s*->>?\s*'(\w+)')?/g)].map(([whole, key]) => ({ whole, key }));
  return [
    ...dotted.filter((d) => !(d.table ? TABLES.includes(d.whole) : COLUMNS.includes(d.column))).map((d) => d.whole),
    ...variants.filter((v) => !VARIANT_KEYS.includes(v.key)).map((v) => v.whole),
    ...(code.match(PRIVATE) ?? []),
  ];
}

/** The body in force: the newest migration that defines the function, without its comments. */
function deliveryBuilder(): string {
  const newest = readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort()
    .map((f) => readFileSync(join(migrations, f), 'utf8')).filter((sql) => sql.includes(START)).at(-1) ?? '';
  const body = newest.slice(newest.indexOf(START) + START.length);
  return body.slice(0, body.indexOf('$fn$;')).replace(/--.*$/gm, '');
}

describe('2990`s delivery photos for the Venture Portal read nothing private', () => {
  it('the function that builds them', () => {
    const builder = deliveryBuilder();
    expect(builder).toContain("'homeType'");
    expect(builder).toContain("c.code = '2990'");
    expect(notListed(builder)).toEqual([]);
  });

  it.each([
    "'name', a.debtor_name", "'phone', d.phone", "'town', COALESCE(t.city, d.address2)", "'postcode', d.postcode", "'sign', d.signature_data", "'at', d.pod_lat",
    "'driver', d.driver_name", "'by', d.salesperson_id", "'note', i.notes", "'note', i.variants ->> 'extraAddonNote'", "'remark', i.variants ->> 'remark'",
    "'price', i.unit_price_sen", "'extra', i.variants ->> 'extraAddonAmountRM'", "'summary', i.variants ->> 'summary'", "'all', i.variants", 'to_jsonb(d)',
    'SELECT d.* FROM scm.delivery_orders d', 'SELECT debtor_name FROM scm.delivery_orders', 'JOIN scm.customers q ON true', "'new', d.a_column_added_later",
    "'new', i.variants -> 'aKeyAddedLater'", "'path', i.variants #>> '{remark}'",
  ])('would stop %s', (line) => {
    expect(notListed(line)).not.toEqual([]);
  });

  it.each(["'seatSize', i.variants ->> 'seatHeight'", "'x', i.variants -> 'x'", "'photoId', md5('vp-delivery-photo:' || k.v)::uuid", "'town', COALESCE(t.city, '')"])(
    'lets %s through', (line) => {
      expect(notListed(line)).toEqual([]);
    });
});
