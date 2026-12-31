
import { OUTSTANDING_MAX_PAGES, OUTSTANDING_PAGE } from './outstanding-po-lines';
import { FRESH_READ, SqlParams, selectCol, whereOf, type SqlFilterRecorder } from './pgrest-sql';
import { jsonRows, trySql } from './list-sql';
import { isPackingOn } from '../../db/packed';

export type SqlEnv = { HYPERDRIVE?: { connectionString: string }; DATABASE_URL?: string; DB_PACKED?: string };

const BASE_COLS = ['doc_no', 'linked_ac_docno'];
const CAP = OUTSTANDING_PAGE * OUTSTANDING_MAX_PAGES;

type Paged<T> = { data: T[]; error: null; truncated: boolean };

export function soFunnelStatements(cols: readonly string[], scope: (q: SqlFilterRecorder) => unknown) {
  const vp = new SqlParams();
  const viewWhere = whereOf(scope, vp);
  const bp = new SqlParams();
  const baseWhere = whereOf((q) => (scope(q) as SqlFilterRecorder).not('linked_ac_docno', 'is', null), bp);
  return {
    view: {
      text: `SELECT ${cols.map(selectCol).join(', ')} FROM scm.mfg_sales_orders_with_payment_totals t WHERE ${FRESH_READ} AND ${viewWhere} ORDER BY t.doc_no ASC LIMIT ${CAP}`,
      values: vp.values,
      cols,
    },
    base: {
      text: `SELECT ${BASE_COLS.map(selectCol).join(', ')} FROM scm.mfg_sales_orders t WHERE ${FRESH_READ} AND ${baseWhere} ORDER BY t.doc_no ASC LIMIT ${CAP}`,
      values: bp.values,
      cols: BASE_COLS,
    },
  };
}

export function soFunnelRowsSql<V, B>(
  env: SqlEnv,
  cols: readonly string[],
  scope: (q: SqlFilterRecorder) => unknown,
): Promise<{ view: Paged<V>; base: Paged<B> } | null> {
  return trySql(env, 'so-funnel-values', async (sql) => {
    const st = soFunnelStatements(cols, scope);
    const [view, base] = await Promise.all([
      jsonRows<V>(sql, st.view.text, st.view.values, st.view.cols, isPackingOn(env)),
      jsonRows<B>(sql, st.base.text, st.base.values, st.base.cols, isPackingOn(env)),
    ]);
    return {
      view: { data: view, error: null, truncated: view.length >= CAP },
      base: { data: base, error: null, truncated: base.length >= CAP },
    };
  });
}
