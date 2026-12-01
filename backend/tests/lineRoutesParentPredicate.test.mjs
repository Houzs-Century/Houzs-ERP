// @vitest-project light
// A line edit or delete under /:id/items/:itemId must prove the line belongs to
// the document in the URL. Without the parent predicate, a request naming
// document A could edit or delete a line of document B (same company), past B's
// own status and downstream locks, which were checked on A.
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const ROUTES = [
  { file: 'grns.ts', router: 'grns', table: 'grn_items', parent: "eq('grn_id', grnId)" },
  { file: 'mfg-purchase-orders.ts', router: 'mfgPurchaseOrders', table: 'purchase_order_items', parent: "eq('purchase_order_id', poId)" },
  { file: 'purchase-consignment-orders.ts', router: 'purchaseConsignmentOrders', table: 'purchase_consignment_order_items', parent: "eq('purchase_consignment_order_id', pcoId)" },
  { file: 'consignment-returns.ts', router: 'consignmentReturns', table: 'consignment_delivery_return_items', parent: "eq('consignment_delivery_return_id', id)" },
  { file: 'purchase-consignment-receives.ts', router: 'purchaseConsignmentReceives', table: 'purchase_consignment_receive_items', parent: "eq('pc_receive_id', receiveId)" },
  { file: 'purchase-consignment-returns.ts', router: 'purchaseConsignmentReturns', table: 'purchase_consignment_return_items', parent: "eq('purchase_consignment_return_id', prId)" },
];

/** The handler body registered for `verb` on '/:id/items/:itemId', up to its closing `});`. */
function handlerBody(src, router, verb) {
  const start = src.indexOf(`${router}.${verb}('/:id/items/:itemId',`);
  if (start < 0) return null;
  const re = /\r?\n\}\)\)?;/g;
  re.lastIndex = start;
  const m = re.exec(src);
  return m ? src.slice(start, m.index) : src.slice(start);
}

describe('line edit / delete routes check the line is on the document in the URL', () => {
  for (const r of ROUTES) {
    const src = readFileSync(new URL(`../src/scm/routes/${r.file}`, import.meta.url), 'utf8');
    for (const verb of ['patch', 'delete']) {
      test(`${r.file} ${verb.toUpperCase()} /:id/items/:itemId`, () => {
        const body = handlerBody(src, r.router, verb);
        expect(body, 'route not found').not.toBeNull();
        const statements = body.split(/;\s*\n/).filter((s) => s.includes(`from('${r.table}')`) && s.includes("eq('id', itemId)"));
        expect(statements.length).toBeGreaterThan(0);
        for (const s of statements) expect(s, s.trim().slice(0, 200)).toContain(r.parent);
      });
    }
  }
});
