import { describe, expect, it } from 'vitest';
import { fromArrays, positionalSql } from './list-sql';
import { selectCol } from './pgrest-sql';
import { SO_CUSTOMER_COLS, soCustomerRowsStatement } from './so-customers-sql';
import { soFunnelStatements } from './so-funnel-values-sql';

const id = <T>(q: T): T => q;
const quoted = (cols: readonly string[]) => cols.map((c) => `t."${c}"`).join(', ');

describe('positional rows: json_build_array order equals the column list', () => {
  it('wraps a SELECT as json_agg of json_build_array over the quoted columns, in order', () => {
    expect(positionalSql('SELECT 1', ['b', 'a'])).toBe(
      `SELECT coalesce(json_agg(json_build_array(t."b", t."a")), '[]'::json)::text AS body FROM (SELECT 1) t`,
    );
  });

  it('refuses more than 100 columns, the json_build_array argument limit', () => {
    const cols = Array.from({ length: 101 }, (_, i) => `c${i}`);
    expect(() => positionalSql('SELECT 1', cols)).toThrow(/100/);
    expect(() => positionalSql('SELECT 1', cols.slice(0, 100))).not.toThrow();
  });

  it('funnel view: inner select list and outer array list are the same columns in the same order', () => {
    const cols = ['doc_no', 'so_line_warehouse_ids', 'debtor_name'];
    const st = soFunnelStatements(cols, id);
    expect(st.view.cols).toEqual(cols);
    expect(st.view.text).toContain(`SELECT ${cols.map(selectCol).join(', ')} FROM`);
    expect(st.view.text).toContain('scm.so_line_warehouse_ids(t) AS "so_line_warehouse_ids"');
    expect(positionalSql(st.view.text, st.view.cols)).toContain(`json_build_array(${quoted(cols)})`);
    expect(st.base.cols).toEqual(['doc_no', 'linked_ac_docno']);
    expect(positionalSql(st.base.text, st.base.cols)).toContain('json_build_array(t."doc_no", t."linked_ac_docno")');
  });

  it('customers: the array carries SO_CUSTOMER_COLS in order', () => {
    const st = soCustomerRowsStatement(id);
    const cols = SO_CUSTOMER_COLS.split(', ');
    expect(st.cols).toEqual(cols);
    expect(positionalSql(st.text, st.cols)).toContain(`json_build_array(${quoted(cols)})`);
  });
});

describe('fromArrays rebuilds the object json_agg(t) used to send', () => {
  it('string, number, null, array and date string survive', () => {
    const cols = ['doc_no', 'local_total_sen', 'phone', 'so_line_warehouse_ids', 'so_date'];
    const asObject = { doc_no: 'SO-1', local_total_sen: 12345, phone: null, so_line_warehouse_ids: [3, 7], so_date: '2026-12-14' };
    const asArray = JSON.parse(JSON.stringify(cols.map((c) => asObject[c as keyof typeof asObject]))) as unknown[];
    expect(fromArrays(cols, [asArray])).toEqual([asObject]);
  });
});

describe('customers: held and cancelled rows are dropped in SQL, as the route drops them', () => {
  it('drops on_hold, any-case ON_HOLD and exact CANCELLED in WHERE, before ORDER BY', () => {
    const { text } = soCustomerRowsStatement(id);
    expect(text).toContain("coalesce(t.on_hold, false) = false AND coalesce(upper(t.status::text), '') <> 'ON_HOLD' AND coalesce(t.status::text, '') <> 'CANCELLED'");
    expect(text.indexOf("<> 'CANCELLED'")).toBeLessThan(text.indexOf('ORDER BY'));
  });
});
