/** Per DO stock-out that no lot fully covers: how many of its uncovered units the
 *  delivery order gave back, so are not owed by any lot. A lowered DO keeps its OUT
 *  at the original qty and records the return as a balancing IN, so a true shortage
 *  is `ABS(qty) - consumed - returned_qty`, never `ABS(qty) - consumed`.
 *
 *  The DO's own shortage comes from scm.fn_do_bucket_short, the figure both reconcile
 *  functions cap at. Where one DO has several OUTs in a bucket it is handed out oldest
 *  first, as the reconcile does, so the OUTs together are never short by more than the DO.
 *
 *  Yields (movement_id, do_id, returned_qty); LEFT JOIN it and read a missing row as 0.
 *  @param {string} movements qualified inventory_movements
 *  @param {string} consumptions qualified inventory_lot_consumptions */
export const doOutReturnedSql = (movements = "scm.inventory_movements", consumptions = "scm.inventory_lot_consumptions") => `
  SELECT s.id AS movement_id, s.source_doc_id AS do_id,
         (s.own - GREATEST(0, LEAST(s.own, s.do_short - s.earlier)))::int AS returned_qty
    FROM (
      SELECT o.*,
             scm.fn_do_bucket_short(o.source_doc_id, o.warehouse_id, o.item_code, o.vk, o.batch_no) AS do_short,
             COALESCE(SUM(o.own) OVER (
               PARTITION BY o.source_doc_id, o.warehouse_id, o.item_code, o.vk, o.batch_no
               ORDER BY o.created_at, o.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS earlier
        FROM (
          SELECT mo.id, mo.source_doc_id, mo.warehouse_id, mo.item_code, COALESCE(mo.variant_key, '') AS vk, mo.batch_no, mo.created_at,
                 ABS(mo.qty) - COALESCE(co.consumed, 0) AS own
            FROM ${movements} mo
            LEFT JOIN (SELECT movement_id, SUM(qty_consumed) AS consumed FROM ${consumptions} GROUP BY movement_id) co
              ON co.movement_id = mo.id
           WHERE mo.movement_type = 'OUT' AND mo.source_doc_type = 'DO'
        ) o
       WHERE o.own > 0
    ) s`;

/** Units of one OUT no lot covers and the DO still owes, from a row read with the join above.
 *  @param {{ qty: number|string, consumed: number|string, returned: number|string }} m */
export const shortOf = (m) => Math.abs(Number(m.qty)) - Number(m.consumed) - Number(m.returned);
