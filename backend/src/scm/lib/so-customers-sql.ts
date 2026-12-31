
import { FRESH_READ, SqlParams, selectCol, whereOf, type SqlFilterRecorder } from './pgrest-sql';
import { jsonRows, trySql } from './list-sql';
import { isPackingOn } from '../../db/packed';

export const SO_CUSTOMER_COLS = 'doc_no, status, on_hold, debtor_name, phone, local_total_sen, created_at, so_date, line_count';
const COLS = SO_CUSTOMER_COLS.split(', ');
const MAX_ROWS = 50_000;

export function soCustomerRowsStatement(scope: (q: SqlFilterRecorder) => unknown) {
  const p = new SqlParams();
  const where = whereOf(scope, p);
  return {
    text: `SELECT ${COLS.map(selectCol).join(', ')} FROM scm.mfg_sales_orders t WHERE ${FRESH_READ} AND coalesce(t.on_hold, false) = false AND coalesce(upper(t.status::text), '') <> 'ON_HOLD' AND coalesce(t.status::text, '') <> 'CANCELLED' AND ${where} ORDER BY t.so_date DESC, t.doc_no ASC LIMIT ${MAX_ROWS}`,
    values: p.values,
    cols: COLS,
  };
}

export function soCustomerRowsSql<T>(
  env: { HYPERDRIVE?: { connectionString: string }; DATABASE_URL?: string; DB_PACKED?: string },
  scope: (q: SqlFilterRecorder) => unknown,
): Promise<T[] | null> {
  return trySql(env, 'so-customers', (sql) => {
    const st = soCustomerRowsStatement(scope);
    return jsonRows<T>(sql, st.text, st.values, st.cols, isPackingOn(env));
  });
}
