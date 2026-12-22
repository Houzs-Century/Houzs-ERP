// Reads that used to stop silently at PostgREST's 1,000-row reply (or a hard
// .limit()) and hand the user a wrong answer with no error.
//
// Every fake client here has the server's ceiling (maxRows = 1,000) and is fed
// more rows than that. Each read must still see all of them, or say plainly
// that it could not.

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { chunkIn, paginateAll, PAGE } from '../src/scm/lib/paginate-all';
import { loadRemarkFlags } from '../src/scm/routes/delivery-remarks';
import { latestFixPerLorry } from '../src/scm/routes/lorries';
import { loadJobProgressSince } from '../src/scm/routes/delivery-job-progress';
import { soPoLockedMany } from '../src/scm/lib/so-po-lock';
import { soConvertedPos } from '../src/scm/lib/so-converted-po';
import { kmByLorryForRange, KM_MAX_DAYS, daysInRange } from '../src/scm/lib/lorry-km-range';
import { kmFromFixes } from '../src/scm/lib/lorry-km';
import { deliverDueShippedOrders } from '../src/scm/lib/deliver-due-shipped';
import { deliveredUninvoiced } from '../src/scm/lib/auto-final-invoice';
import { loadAssrChatState } from '../src/scm/lib/assr-arrangement-message';
import { loadKnownPurchaseCostSen } from '../src/scm/lib/zero-cost-receipt-guard';
import { LEDGER_LINE_LIMIT, LEDGER_TOO_LONG } from '../src/acc/ledger-reads';
import { balancesHandler } from '../src/scm/routes/accounting';
import { ledgerReport, type LedgerReport } from '../src/scm/routes/accounting-ledger';
import { balanceSheetReport, pnlReport } from '../src/scm/routes/accounting-reports';

const CEILING = 1000;
const capped = (tables: Record<string, Row[]>) => fakeSb(tables, {}, [], [], CEILING);
const pad = (n: number, w = 5) => String(n).padStart(w, '0');

/** A client whose every page is full: the read can never reach a short page. */
function endlessSb() {
  const builder: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'gte', 'lt', 'order', 'in', 'filter']) builder[m] = () => builder;
  builder.range = (from: number, to: number) => Promise.resolve({
    data: Array.from({ length: to - from + 1 }, (_, i) => ({ lorry_id: 'L1', lat: 3, lng: 101, recorded_at: new Date(Date.UTC(2026, 9, 20) + (from + i) * 1000).toISOString() })),
    error: null,
  });
  return { from: () => builder };
}

describe('paginateAll / chunkIn report a stop at the page guard', () => {
  test('a read that only ever gets full pages comes back truncated, not silently short', async () => {
    const r = await paginateAll((from, to) => Promise.resolve({ data: Array.from({ length: to - from + 1 }, (_, i) => from + i), error: null }));
    expect(r.truncated).toBe(true);
    expect(r.data).toHaveLength(50 * PAGE);
  });

  test('a read that ends on a short page is complete', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({ id: i }));
    const r = await paginateAll((from, to) => Promise.resolve({ data: rows.slice(from, to + 1), error: null }));
    expect(r).toEqual({ data: rows, error: null, truncated: false });
  });

  test('chunkIn carries a batch\'s truncation out', async () => {
    const r = await chunkIn(['a', 'b'], (_b, from, to) => Promise.resolve({ data: Array.from({ length: to - from + 1 }, () => 1), error: null }));
    expect(r.truncated).toBe(true);
  });
});

describe('/delivery-remarks/flags', () => {
  test('every order with a remark keeps its pill past 1,000 remarks', async () => {
    const remarks: Row[] = Array.from({ length: 1500 }, (_, i) => ({ id: i + 1, so_doc_no: `SO-${pad(i % 1200)}` }));
    const r = await loadRemarkFlags(capped({ delivery_remarks: remarks }));
    if (!r.ok) throw new Error(r.reason);
    expect(r.flags).toHaveLength(1200);
    expect(r.flags.reduce((n, f) => n + f.count, 0)).toBe(1500);
    expect(r.flags.find((f) => f.soDocNo === 'SO-01199')).toEqual({ soDocNo: 'SO-01199', count: 1 });
  });
});

describe('/lorries/positions/latest', () => {
  test('the newest fix per lorry comes from the database function; only fixes since the stops cut-off are read from lorry_positions', async () => {
    const now = Date.UTC(2026, 10, 10, 12);
    const since = new Date(now - 24 * 3600_000).toISOString();
    const stopsFrom = new Date(now - 60_000).toISOString();
    const fixes: Row[] = Array.from({ length: 1200 }, (_, i) => ({ id: `f${pad(i)}`, lorry_id: 'A', lat: 3, lng: 101, speed_kmh: 40, heading: 0, ignition: true, street: null, recorded_at: new Date(now - (i + 2) * 60_000).toISOString(), received_at: null }));
    const sb = capped({ lorry_positions: fixes });
    const newestA = fixes[0];
    const parked = { lorry_id: 'E', lat: 3.1, lng: 101.1, speed_kmh: 0, heading: 0, ignition: false, street: 'Depot', recorded_at: new Date(now - 23 * 3600_000).toISOString(), received_at: null };
    sb.rpcHandlers.lorry_latest_fixes = () => [newestA, parked];
    const r = await latestFixPerLorry(sb, since, stopsFrom);
    expect(r.error).toBeNull();
    expect(r.truncated).toBe(false);
    expect(r.data.map((f) => [f.lorry_id, f.recorded_at, f.stops])).toEqual([['A', newestA.recorded_at, []], ['E', parked.recorded_at, []]]);
    expect(sb.rpcCalls).toEqual([{ fn: 'lorry_latest_fixes', args: { p_since: since } }]);
  });

  test('a failed read says so instead of showing an empty map', async () => {
    const now = new Date().toISOString();
    const r = await latestFixPerLorry(capped({}), now, now);
    expect(r.data).toEqual([]);
    expect(r.error).toMatch(/lorry_latest_fixes/);
  });

  test('each lorry carries where it stood still today, from the same rows, and nothing from before today', async () => {
    const at = (min: number) => new Date(Date.UTC(2026, 11, 10, 2, min)).toISOString();
    const row = (id: string, lat: number, min: number): Row => ({ id, lorry_id: 'A', lat, lng: 101.6, speed_kmh: 0, heading: 0, ignition: false, street: null, recorded_at: at(min), received_at: null });
    const fixes = [
      row('y1', 3.5, -600), row('y2', 3.5, -595), // yesterday evening, before the cut-off: parked, but not today
      row('a', 3.0, 0), row('b', 3.1, 5), row('c', 3.1005, 10), row('d', 3.1008, 25), row('e', 3.2, 30),
    ];
    const sb = capped({ lorry_positions: fixes });
    sb.rpcHandlers.lorry_latest_fixes = () => [fixes[fixes.length - 1]];
    const r = await latestFixPerLorry(sb, at(-24 * 60), at(-60));
    expect(r.error).toBeNull();
    const a = r.data.find((f) => f.lorry_id === 'A')!;
    expect(a.recorded_at).toBe(at(30));
    expect(a.stops.map((s) => [s.start, s.end, s.minutes])).toEqual([[at(5), at(25), 20]]);
  });
});

describe('/delivery-jobs/progress', () => {
  test('1,500 legs in the window all come back (the old .limit(5000) gave 1,000)', async () => {
    const rows: Row[] = Array.from({ length: 1500 }, (_, i) => ({ id: `jp${pad(i)}`, company_id: 1, source_type: 'dp', source_id: String(i), leg: 'delivery', updated_at: '2026-11-01T00:00:00Z' }));
    rows.push({ id: 'other-co', company_id: 2, source_type: 'dp', source_id: 'x', leg: 'delivery', updated_at: '2026-11-01T00:00:00Z' });
    rows.push({ id: 'no-co', company_id: null, source_type: 'project', source_id: 'p', leg: 'setup', updated_at: '2026-11-01T00:00:00Z' });
    const r = await loadJobProgressSince(capped({ job_progress: rows }), '2026-10-01', [1]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.rows).toHaveLength(1501); // company 1 plus the company-less leg; never company 2
    expect(r.rows.some((x) => x.source_id === 'x')).toBe(false);
  });
});

/** 200 orders x 6 lines = 1,200 SO lines; the PO sits on the LAST order's last line. */
function soWithPoOnLastLine() {
  const docs = Array.from({ length: 200 }, (_, i) => `SO-${pad(i)}`);
  const lines: Row[] = [];
  docs.forEach((doc, d) => { for (let l = 0; l < 6; l++) lines.push({ id: `li-${pad(d)}-${l}`, doc_no: doc, company_id: 1 }); });
  return {
    docs,
    tables: {
      mfg_sales_order_items: lines,
      purchase_order_items: [{ id: 'poi-1', so_item_id: 'li-00199-5', purchase_order_id: 'po-1', company_id: 1 }],
      purchase_orders: [{ id: 'po-1', po_number: 'PO-0001', status: 'DRAFT', company_id: 1 }],
    } as Record<string, Row[]>,
  };
}

describe('soPoLockedMany / soConvertedPos', () => {
  test('an order whose lines fall past the first 1,000 still shows as PO-locked', async () => {
    const { docs, tables } = soWithPoOnLastLine();
    const locked = await soPoLockedMany(capped(tables), docs);
    expect([...locked]).toEqual(['SO-00199']);
  });

  test('an order whose lines fall past the first 1,000 still lists its PO', async () => {
    const { docs, tables } = soWithPoOnLastLine();
    const pos = await soConvertedPos(capped(tables), docs, 1);
    expect(pos.get('SO-00199')).toEqual([{ id: 'po-1', po_number: 'PO-0001' }]);
  });
});

describe('Lorry Capacity GPS km', () => {
  /* Two Malaysia days, 1,400 fixes each for one lorry moving 0.01 deg of
     latitude every 5 minutes, so each day alone passes the 1,000-row reply. */
  function twoDays() {
    const fixes: Row[] = [];
    const perDay: Row[][] = [[], []];
    for (const [d, day] of ['2026-11-01', '2026-11-02'].entries()) {
      const start = Date.parse(`${day}T00:00:00+08:00`);
      for (let i = 0; i < 1400; i++) {
        const f = { id: `${day}-${pad(i)}`, lorry_id: 'L1', lat: 3 + (i % 2) * 0.01, lng: 101, recorded_at: new Date(start + i * 60_000).toISOString() };
        fixes.push(f);
        perDay[d]!.push(f);
      }
    }
    return { fixes, perDay };
  }

  test('km over the range counts every fix of every day', async () => {
    const { fixes, perDay } = twoDays();
    const r = await kmByLorryForRange(capped({ lorry_positions: fixes }), '2026-11-01', '2026-11-02');
    if (!r.ok || r.km === null) throw new Error('expected km');
    const expected = Math.round((kmFromFixes(perDay[0] as never) + kmFromFixes(perDay[1] as never)) * 10) / 10;
    expect(expected).toBeGreaterThan(0);
    expect(r.km.get('L1')).toBe(expected);
  });

  test('a range longer than the limit gives no km and says why', async () => {
    expect(daysInRange('2026-01-01', '2026-03-31').length).toBeGreaterThan(KM_MAX_DAYS);
    const r = await kmByLorryForRange(capped({ lorry_positions: [] }), '2026-01-01', '2026-03-31');
    expect(r).toMatchObject({ ok: true, km: null });
  });

  test('a day that hits the page guard gives no km rather than a short one', async () => {
    const r = await kmByLorryForRange(endlessSb(), '2026-11-01', '2026-11-01');
    expect(r).toMatchObject({ ok: true, km: null });
    if (r.ok && r.km === null) expect(r.incomplete).toContain('2026-11-01');
  });
});

describe('deliverDueShippedOrders', () => {
  test('scans every SHIPPED order, not the first 1,000', async () => {
    const sos: Row[] = Array.from({ length: 1500 }, (_, i) => ({ doc_no: `SO-${pad(i)}`, company_id: 1, status: 'SHIPPED', customer_state: 'Selangor', customer_country: 'Malaysia' }));
    const r = await deliverDueShippedOrders(capped({ mfg_sales_orders: sos, delivery_orders: [] }), '2026-11-10', null, { stopAt: Infinity, orders: Infinity });
    expect(r).toEqual({ scanned: 1500, delivered: 0, skipped: 1500 });
  });
});

describe('deliveredUninvoiced', () => {
  test('the backlog reaches deliveries past the first 1,000, and invoices past 1,000 still count', async () => {
    const tables: Record<'mfg_sales_orders' | 'mfg_sales_order_items' | 'delivery_orders' | 'delivery_order_items' | 'sales_invoices', Row[]> = {
      mfg_sales_orders: [], mfg_sales_order_items: [], delivery_orders: [], delivery_order_items: [], sales_invoices: [],
    };
    for (let i = 0; i < 1200; i++) {
      const n = pad(i);
      const notInvoiced = i === 1150;
      tables.mfg_sales_orders.push({ doc_no: `SO-${n}`, company_id: 2, status: 'DELIVERED', local_total_sen: 5000, total_revenue_sen: 5000 });
      tables.mfg_sales_order_items.push({ id: `sl-${n}`, doc_no: `SO-${n}`, company_id: 2, item_code: 'MAT-Q', item_group: 'mattress', qty: 1, total_sen: 5000, cancelled: false });
      tables.delivery_orders.push({ id: `do-${n}`, so_doc_no: `SO-${n}`, company_id: 2, status: 'DELIVERED', migrated_no_stock: false, local_total_sen: 5000, do_date: '2026-10-05', customer_delivery_date: null, delivered_at: null, customer_delivered_date: null });
      tables.delivery_order_items.push({ id: `dl-${n}`, delivery_order_id: `do-${n}`, company_id: 2, so_item_id: `sl-${n}`, item_code: 'MAT-Q', item_group: 'mattress', qty: 1, unit_price_sen: 5000, discount_sen: 0 });
      if (!notInvoiced) tables.sales_invoices.push({ id: `si-${n}`, so_doc_no: `SO-${n}`, company_id: 2, status: 'POSTED', total_sen: 5000 });
    }
    const r = await deliveredUninvoiced(capped(tables), 2);
    expect(r).toEqual({ ok: true, orders: [{ docNo: 'SO-01150', deliveredOn: '2026-10-05', deliveredSen: 5000, leftToPerson: null }] });
  });
});

describe('loadAssrChatState', () => {
  test('a case whose only send is older than 1,200 newer rows keeps its state', async () => {
    const log: Row[] = [];
    for (let i = 0; i < 1200; i++) log.push({ id: `w${pad(i)}`, doc_no: 'assr:1:delivery', source: 'delivery-planning', success: true, payload: '{}', created_at: new Date(Date.UTC(2026, 10, 9) + i * 1000).toISOString() });
    log.push({ id: 'old', doc_no: 'assr:2:delivery', source: 'delivery-planning', success: true, payload: '{}', created_at: '2026-10-01T00:00:00Z' });
    const state = await loadAssrChatState(capped({ wa_message_log: log }) as never, ['assr:1:delivery', 'assr:2:delivery']);
    expect(state.get('assr:2:delivery')?.delivery_message_status).toBe('Done Send');
  });
});

describe('loadKnownPurchaseCostSen', () => {
  test('a code with an older priced lot is still known behind 1,200 newer lots of another code', async () => {
    const lots: Row[] = Array.from({ length: 1200 }, (_, i) => ({ id: `lot${pad(i)}`, item_code: 'BUSY', unit_cost_sen: 500, received_at: new Date(Date.UTC(2026, 10, 1) + i * 1000).toISOString(), company_id: 1 }));
    lots.push({ id: 'quiet', item_code: 'QUIET', unit_cost_sen: 777, received_at: '2026-01-01T00:00:00Z', company_id: 1 });
    const known = await loadKnownPurchaseCostSen(capped({ inventory_lots: lots }), ['BUSY', 'QUIET'], 1);
    expect(known.get('QUIET')).toBe(777);
    expect(known.get('BUSY')).toBe(500);
  });
});

describe('a ledger longer than one read (owner 2026-12-21 「一起改」)', () => {
  const JOURNALS = 30_000;
  const inDecember = (n: number): boolean => n >= JOURNALS - 200;
  const ledger = (): Row[] => Array.from({ length: JOURNALS }, (_, n) => n).flatMap((n) => {
    const day = inDecember(n) ? '2026-12-10' : `2026-${pad(9 + (n % 3), 2)}-${pad(1 + (n % 28), 2)}`;
    const leg = (side: string, code: string, type: string, dr: number, cr: number): Row => ({
      line_id: `${pad(n, 6)}-${side}`, line_no: 1, company_id: 1, je_no: `JE-${pad(n)}`, entry_date: day, source_type: 'SI', source_doc_no: `SI-${pad(n)}`,
      account_code: code, account_name: code, account_type: type, debit_sen: dr, credit_sen: cr, posted: true, reversed: false, reversed_by_je: null,
    });
    return [leg('a', '310-0010', 'ASSET', 100, 0), leg('b', '500-0001', 'INCOME', 0, 100)];
  });
  const accounts: Row[] = [
    { company_id: 1, account_code: '310-0010', account_name: 'BANK', account_type: 'ASSET', section: 'CURRENT ASSETS', parent_code: null, is_active: true },
    { company_id: 1, account_code: '500-0001', account_name: 'SALES', account_type: 'INCOME', section: 'SALES', parent_code: null, is_active: true },
  ];
  const balance = (code: string, type: string, dr: number, cr: number): Row => ({ company_id: 1, account_code: code, account_name: code, account_type: type, total_debit_sen: dr, total_credit_sen: cr, balance_sen: Math.abs(dr - cr) });
  const appOver = (sb: unknown) => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('supabase' as never, sb as never);
      c.set('companyId' as never, 1 as never);
      c.set('allowedCompanyIds' as never, [1] as never);
      c.set('houzsUser' as never, { name: 'T', permissions_set: new Set(['scm.payment_voucher.post']) } as never);
      await next();
    });
    app.get('/ledger', ledgerReport as never);
    app.get('/balances', balancesHandler as never);
    app.get('/pnl', pnlReport as never);
    app.get('/bs', balanceSheetReport as never);
    return app;
  };

  test('60,000 lines: the Balance Sheet, the P&L, the Trial Balance as at a day and the balance b/f add up every one', async () => {
    const total = JOURNALS * 100;
    const app = appOver(capped({ v_gl_entries: ledger(), accounts, v_account_balances: [balance('310-0010', 'ASSET', total, 0), balance('500-0001', 'INCOME', 0, total)] }));
    const read = async (path: string) => {
      const res = await app.request(path);
      expect(res.status, await res.clone().text()).toBe(200);
      return res.json();
    };
    expect(JOURNALS * 2).toBeGreaterThan(LEDGER_LINE_LIMIT);
    expect(JSON.stringify(await read('/bs?asOf=2026-12-31'))).toContain(String(total));
    expect(JSON.stringify(await read('/pnl?from=2026-09-01&to=2026-11-30'))).toContain(String(total - 20_000));
    const asAt = await read('/balances?asOf=2026-11-30') as { balances: Row[] };
    expect(asAt.balances.map((b) => b.balance_sen)).toEqual([total - 20_000, total - 20_000]);
    const december = await read('/ledger?from=2026-12-01&to=2026-12-31') as LedgerReport;
    expect(december.blocks.map((b) => [b.code, b.openingSen, b.lines.length, b.closingSen])).toEqual([
      ['310-0010', total - 20_000, 200, total], ['500-0001', total - 20_000, 200, total],
    ]);
  });

  test('a period with more lines than one read holds is refused with the reason, never shown in part', async () => {
    const endlessLedger = {
      rpc: async () => ({ data: [], error: null }),
      from: (table: string) => {
        let after = 0;
        const q: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'in', 'gte', 'lte', 'not', 'is', 'order']) q[m] = () => q;
        q.gt = (_col: string, v: string) => { after = Number(v) + 1; return q; };
        const page = (first: number, n: number) => Promise.resolve({ data: Array.from({ length: n }, (_, i) => ({ line_id: pad(first + i, 9), je_no: 'JE-1', account_code: '310-0010', entry_date: '2026-12-10' })), error: null });
        q.limit = (n: number) => page(after, n);
        q.range = (f: number, t: number) => page(f, table === 'v_gl_entries' ? t - f + 1 : 0);
        q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: table === 'accounts' ? accounts : [], error: null }).then(ok);
        return q;
      },
    };
    const res = await appOver(endlessLedger).request('/ledger?from=2026-12-01&to=2026-12-31');
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'load_failed', reason: LEDGER_TOO_LONG });
  });

  test('every paged read of v_gl_entries goes through wholeRead or ledgerLines; the rest are single rows', () => {
    const src = fileURLToPath(new URL('../src', import.meta.url));
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => join(src, f));
    const cutSilently: string[] = [];
    const notPaged: string[] = [];
    let reads = 0;
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      if (!text.includes("from('v_gl_entries')")) continue;
      const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node, inside: string[]): void => {
        if (ts.isCallExpression(node)) {
          const [first] = node.arguments;
          if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'from' && first && ts.isStringLiteral(first) && first.text === 'v_gl_entries') {
            reads += 1;
            const at = relative(src, file);
            const refuses = inside.includes('wholeRead') || inside.includes('ledgerLines');
            if (!refuses) (inside.some((f) => ['paginateAll', 'paginateAfter', 'chunkIn'].includes(f)) ? cutSilently : notPaged).push(at);
          }
          const callee = ts.isIdentifier(node.expression) ? node.expression.text : '';
          visit(node.expression, inside);
          node.arguments.forEach((a) => visit(a, callee ? [...inside, callee] : inside));
          return;
        }
        ts.forEachChild(node, (child) => visit(child, inside));
      };
      visit(tree, []);
    }
    expect(reads).toBeGreaterThan(20);
    expect(cutSilently, 'wrap the read in wholeRead (acc/ledger-reads.ts)').toEqual([]);
    expect(notPaged.sort(), 'one row, or the entries of one bank match').toEqual(['acc/autocount-receipts.ts', 'acc/receipts.ts', 'scm/routes/acc-logistics-pnl.ts', 'scm/routes/accounting-bank.ts']);
  });
});
