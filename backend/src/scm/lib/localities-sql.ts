import { isPackingOn, packedRows } from '../../db/packed';
import { fromArrays, trySql } from './list-sql';
import { FRESH_READ } from './pgrest-sql';

const COLS = ['id', 'postcode', 'city', 'state', 'state_code', 'country', 'warehouse_id'] as const;

/** The whole list with its digest; `body` is null when the digest is $1 or $2, so an unchanged list is never sent again. */
export const LOCALITIES_SQL = `
WITH list AS MATERIALIZED (
  SELECT coalesce(json_agg(json_build_array(${COLS.map((c) => `t.${c}`).join(', ')}) ORDER BY t.state, t.city, t.postcode, t.id), '[]'::json)::text AS body
    FROM scm.my_localities t WHERE ${FRESH_READ}
), named AS MATERIALIZED (SELECT encode(sha256(convert_to(body, 'UTF8')), 'hex') AS digest, body FROM list)
SELECT digest, CASE WHEN digest IN ($1::text, $2::text) THEN NULL ELSE body END AS body FROM named`;

/** The GET /localities answer for rows read in list order. */
export function localitiesBody(rows: ReadonlyArray<Record<string, unknown>>): string {
  return JSON.stringify({
    localities: rows.map((r) => ({
      id: r.id,
      postcode: r.postcode,
      city: r.city,
      state: r.state,
      stateCode: r.stateCode ?? r.state_code ?? '',
      country: r.country ?? 'Malaysia',
      warehouseId: r.warehouseId ?? r.warehouse_id ?? null,
    })),
  });
}

/** Part of the ETag: change it whenever localitiesBody changes, so no browser keeps the old shape. */
export const LOCALITIES_SHAPE = 'l1';
const TAG = new RegExp(`"${LOCALITIES_SHAPE}-([0-9a-f]{64})"`);
let held: { digest: string; body: string } | null = null;

/** Tests only. */
export function resetHeldLocalities(): void {
  held = null;
}

/** The list over SQL; `body` is null when the browser already holds it. Null when the PostgREST path must answer. */
export function loadLocalitiesSql(
  env: { HYPERDRIVE?: { connectionString: string }; DATABASE_URL?: string; DB_PACKED?: string },
  ifNoneMatch: string | null,
): Promise<{ etag: string; body: string | null } | null> {
  return trySql(env, 'localities', async (sql) => {
    const browser = TAG.exec(ifNoneMatch ?? '')?.[1] ?? '';
    const copy = held;
    const rows = await packedRows<{ digest: string; body: string | null }>(sql, LOCALITIES_SQL, [browser, copy?.digest ?? ''], isPackingOn(env));
    const row = rows.at(0);
    if (!row) throw new Error('localities query returned no row');
    const etag = `W/"${LOCALITIES_SHAPE}-${row.digest}"`;
    if (row.digest === browser) return { etag, body: null };
    if (row.digest === copy?.digest) return { etag, body: copy.body };
    if (row.body === null) throw new Error('localities query left out a list nobody holds');
    const body = localitiesBody(fromArrays<Record<string, unknown>>(COLS, JSON.parse(row.body) as unknown[][]));
    held = { digest: row.digest, body };
    return { etag, body };
  });
}
