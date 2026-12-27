/* Old lot draws booked to the wrong company (repair-consumption-company.mjs).
   NO SHEBANG: backend/tests-pg imports this module. */

const TABLE = 'scm.inventory_lot_consumptions';

const wrongRows = (sql) => sql`
  SELECT c.id::text AS id, c.company_id::int AS was, l.company_id::int AS belongs, c.source_doc_type
    FROM scm.inventory_lot_consumptions c
    JOIN scm.inventory_lots l ON l.id = c.lot_id
    JOIN scm.inventory_movements m ON m.id = c.movement_id
    JOIN scm.warehouses w ON w.id = c.warehouse_id
   WHERE l.company_id = m.company_id AND l.company_id = w.company_id
     AND c.company_id IS DISTINCT FROM l.company_id
   ORDER BY c.id`;

/** Triggers and rules on the table, and whether setting company_id would run them. */
export async function firesOnCompanyUpdate(sql) {
  const triggers = await sql`
    SELECT t.tgname AS name, pg_get_triggerdef(t.oid) AS definition,
           (t.tgenabled <> 'D' AND (t.tgtype & 16) <> 0
             AND (t.tgattr::text = '' OR EXISTS (
               SELECT 1 FROM pg_attribute a
                WHERE a.attrelid = t.tgrelid AND a.attname = 'company_id' AND a.attnum = ANY(t.tgattr::int2[])))) AS fires
      FROM pg_trigger t WHERE t.tgrelid = ${TABLE}::regclass AND NOT t.tgisinternal`;
  const rules = await sql`
    SELECT rulename AS name, pg_get_ruledef(oid) AS definition, ev_enabled <> 'D' AS fires
      FROM pg_rewrite WHERE ev_class = ${TABLE}::regclass AND ev_type = '2'`;
  return [...triggers, ...rules];
}

export async function planRepair(sql) {
  const rows = [...await wrongRows(sql)];
  const [{ n }] = await sql`
    SELECT count(*)::int AS n FROM scm.inventory_lot_consumptions c
      JOIN scm.inventory_lots l ON l.id = c.lot_id
     WHERE c.company_id IS DISTINCT FROM l.company_id`;
  return { rows, leftAlone: n - rows.length, hooks: await firesOnCompanyUpdate(sql) };
}

/** Everything on the rows except company_id, as one digest. */
export async function restOfRows(sql, ids) {
  const [r] = await sql`
    SELECT count(*)::int AS n,
           md5(coalesce(string_agg((to_jsonb(c) - 'company_id')::text, ',' ORDER BY c.id), '')) AS digest
      FROM scm.inventory_lot_consumptions c WHERE c.id::text = ANY(${ids})`;
  return r;
}

export async function applyRepair(sql) {
  return sql.begin(async (tx) => {
    await tx`LOCK TABLE scm.inventory_lot_consumptions IN SHARE ROW EXCLUSIVE MODE`;
    const firing = (await firesOnCompanyUpdate(tx)).filter((h) => h.fires);
    if (firing.length) throw new Error(`refused: ${firing.map((h) => h.name).join(', ')} would run on this update`);
    const ids = [...await wrongRows(tx)].map((r) => r.id);
    const before = await restOfRows(tx, ids);
    const done = await tx`
      UPDATE scm.inventory_lot_consumptions c SET company_id = l.company_id
        FROM scm.inventory_lots l
       WHERE l.id = c.lot_id AND c.id::text = ANY(${ids})
      RETURNING c.id`;
    if (done.length !== ids.length) throw new Error(`updated ${done.length} of ${ids.length} row(s)`);
    return { ids, before };
  });
}

/** What is wrong after the write; an empty list is a pass. */
export async function verifyRepair(sql, { ids, before }) {
  const problems = [];
  const [shape] = await sql`
    SELECT count(*)::int AS n FROM scm.inventory_lot_consumptions c
      JOIN scm.inventory_lots l ON l.id = c.lot_id
      JOIN scm.inventory_movements m ON m.id = c.movement_id
      JOIN scm.warehouses w ON w.id = c.warehouse_id
     WHERE c.id::text = ANY(${ids}) AND c.company_id = l.company_id
       AND c.company_id = m.company_id AND c.company_id = w.company_id`;
  if (shape.n !== ids.length) problems.push(`${ids.length - shape.n} repaired row(s) do not match their lot, movement and warehouse`);
  const after = await restOfRows(sql, ids);
  if (after.n !== before.n || after.digest !== before.digest) problems.push('a column other than company_id differs from before the write');
  const left = [...await wrongRows(sql)].length;
  if (left) problems.push(`${left} row(s) still carry the wrong company`);
  return problems;
}
