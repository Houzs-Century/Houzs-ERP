import { describe, expect, test } from 'vitest';
import { soRouterSource } from './lib/so-router-source';
const routeSource = soRouterSource();

/* Owner rulings 2026-08-08 — every SO line is a catalog SKU (free text never
   saves), and CONFIRMED requires a salesperson, a venue and complete required
   variants. These pin the WIRING: the guards exist, sit on the right paths,
   and run before anything irreversible (inserts, PWP claims).

   Same source-anchored style as mfgSalesOrderAuthzBeforeLease.test.ts — the
   LOGIC is unit-tested in src/scm/lib/validate-item-codes.test.ts and
   src/scm/lib/so-confirm-gate.test.ts; this file makes sure a refactor cannot
   silently unhook them from the routes. */

const between = (hay: string, startAnchor: string, endAnchor: string): string => {
  const start = hay.indexOf(startAnchor);
  expect(start, `anchor not found: ${startAnchor}`).toBeGreaterThanOrEqual(0);
  const end = hay.indexOf(endAnchor, start + startAnchor.length);
  expect(end, `anchor not found after ${startAnchor}: ${endAnchor}`).toBeGreaterThan(start);
  return hay.slice(start, end);
};

describe('create path (createSalesOrderCore)', () => {
  test('the free-text refusal and the ACTIVE catalog guard run before ANY item work', () => {
    const head = between(routeSource, 'async function createSalesOrderCore', 'invalidQtyResponse');
    expect(head).toContain('findFreeTextSoLines(items)');
    expect(head).toContain('freeTextSoLineResponse(freeText)');
    expect(head).toContain('{ requireActive: true }');
  });

  test('the confirm gate runs on non-draft creates BEFORE any PWP claim (a reject burns nothing)', () => {
    const gateAt = routeSource.indexOf('collectSoConfirmProblems({');
    const claimsAt = routeSource.indexOf('const claimedPwpCodes: Array');
    expect(gateAt).toBeGreaterThan(0);
    expect(claimsAt).toBeGreaterThan(0);
    expect(gateAt, 'confirm gate must run before the PWP claim loop').toBeLessThan(claimsAt);
    // …and it is skipped for drafts.
    const gateBlock = routeSource.slice(gateAt - 600, gateAt);
    expect(gateBlock).toContain("asDraft !== true");
  });
});

describe('line mutations', () => {
  test('add-line requires a non-blank code and an ACTIVE catalog member', () => {
    const block = between(routeSource, "mfgSalesOrders.post('/:docNo/items',", "mfgSalesOrders.");
    expect(block).toContain("String(it.itemCode ?? '').trim()");
    expect(block).toContain('{ requireActive: true }');
  });

  test('PATCH refuses blanking the code, and requires ACTIVE only when the code CHANGES', () => {
    const block = between(routeSource, "mfgSalesOrders.patch('/:docNo/items/:itemId',", "mfgSalesOrders.");
    expect(block).toContain("item_code_required");
    expect(block).toContain("String(it.itemCode).trim() !== String(prev.item_code ?? '')");
    expect(block).toContain('{ requireActive: true }');
  });

  test('the amendment submit validates requested new_item_codes as ACTIVE catalog members', () => {
    const block = between(routeSource, "mfgSalesOrders.post('/:docNo/amendments',", 'Two-lane split');
    expect(block).toContain('newItemCode');
    expect(block).toContain('{ requireActive: true }');
  });
});

describe('scan draft dates', () => {
  test('a scan DRAFT is born with NO Processing Date and NO delivery date (owner 2026-08-08, 2990-SO-2608-007)', async () => {
    const scanSource = (await import('../src/scm/routes/scan-so.ts?raw')).default as string;
    const block = between(scanSource, 'function buildDraftSoBodyFromSlip', 'async function runScanJob');
    expect(block).toContain('const scanDelivDate: string | null = null');
    expect(block).toContain('const scanProcDate: string | null = null');
    // The old default pinned processing to the scan day whenever the slip
    // carried a future delivery date — make sure it cannot quietly return.
    expect(block).not.toContain('scanDelivDate ? scanToday : null');
  });
});

describe('status route', () => {
  test('DRAFT→CONFIRMED runs the confirm gate before the status write commits', () => {
    // Anchor changed 2026-08-18 — the handler is now a named export, mounted at the
    // bottom of the file; the old route-mount anchor slices nothing.
    const block = between(routeSource, 'export const patchMfgSalesOrderStatusHandler', 'const commitStatusChange');
    expect(block).toContain("fromNorm === 'DRAFT' && toStatus === 'CONFIRMED'");
    expect(block).toContain("soConfirmProblemsForDoc(sb, docNo, c.get('companyCode') ?? null)");
    expect(block).toContain('validationFailedBody(confirmProblems)');
  });

  test('money taken on the draft gets its deposit invoices once the status write went through, on the company of the request', () => {
    const block = between(routeSource, 'export const patchMfgSalesOrderStatusHandler', 'await creditFromCancelledSo(sb');
    const refused = block.indexOf('if (!statusResponse.ok) return statusResponse;');
    const issued = block.indexOf('await issueDepositInvoicesOnceLive(sb, { companyId: co.companyId, soDocNo: docNo, fromStatus: fromNorm, toStatus });');
    expect(refused).toBeGreaterThan(0);
    expect(issued).toBeGreaterThan(refused);
  });
});

/* Owner 2026-11-11: Sabah / Sarawak / Labuan / Kelantan / Terengganu / Perlis /
   Singapore need a transport fee above RM 0. Logic: src/scm/shared/so-transport-fee.test.ts. */
describe('transport fee gate', () => {
  test('the confirmed create checks it before the PWP claim loop', () => {
    const feeAt = routeSource.indexOf("const feeProblem = transportFeeProblem(c.get('companyCode') ?? null, createState");
    expect(feeAt).toBeGreaterThan(routeSource.indexOf('collectSoConfirmProblems({'));
    expect(feeAt).toBeLessThan(routeSource.indexOf('const claimedPwpCodes: Array'));
  });

  test('the live check asks it on a create and on a scanned draft being confirmed', () => {
    const validate = between(routeSource, "mfgSalesOrders.post('/validate'", 'return c.json({ problems }, 200);');
    expect(validate).toContain('transportFeeProblem(');
    expect(validate).toContain("body.confirmingDraft === true");
    expect(validate).toContain('stateMoved');
  });

  test('header State change, line PATCH, line DELETE and amendment submit all ask it (owner: 改单也要 lock)', () => {
    expect(routeSource.match(/await transportFeeEditRefusal\(/g)?.length).toBe(4);
    const header = between(routeSource, 'export const patchMfgSalesOrderHeaderHandler', "if (body['salesLocation'] === undefined)");
    expect(header).toContain("kind: 'header'");
    const del = between(routeSource, "mfgSalesOrders.delete('/:docNo/items/:itemId'", "sb.from('mfg_sales_order_items').delete()");
    expect(del).toContain("kind: 'line', itemId, after: null");
    const patch = between(routeSource, "mfgSalesOrders.patch('/:docNo/items/:itemId'", "sb.from('mfg_sales_order_items').update(updates)");
    expect(patch).toContain("kind: 'line', itemId, after:");
    const amend = between(routeSource, "mfgSalesOrders.post('/:docNo/amendments'", 'Two-lane split');
    expect(amend).toContain("kind: 'amendment'");
  });
});
