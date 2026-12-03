import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  loadSoLinesOrderedSincePlan,
  FROM_SOS_NO_WRITE_REFUSALS,
  settleFromSosForMrp,
  fromSosOutcomeLog,
  parsePlanAsOf,
  soLinesOrderedSincePlan,
  type PoLineSince,
} from '../src/scm/lib/mrp-plan-freshness';

/* B6: the MRP page reads a stored plan, and an MRP convert has no qty cap on a
   pooled line, so a second "Proceed PO" on the same (stale) plan ordered the
   same goods twice. The convert now carries the plan's computedAt and is
   refused when a live PO line on those SO lines is newer than the plan. */
const PLAN = Date.parse('2026-11-09T02:00:00.000Z');
const line = (so: string, at: string, status: string | null): PoLineSince =>
  ({ so_item_id: so, created_at: at, po: status === null ? null : { status } });

describe('soLinesOrderedSincePlan', () => {
  it('names a line that got a live PO after the plan was calculated', () => {
    expect(soLinesOrderedSincePlan([line('a', '2026-11-09T02:05:00Z', 'SUBMITTED')], PLAN)).toEqual(['a']);
  });

  it('ignores POs the plan already counted, and POs that are not supply', () => {
    expect(soLinesOrderedSincePlan([
      line('a', '2026-11-09T01:59:00Z', 'SUBMITTED'),
      line('b', '2026-11-09T02:05:00Z', 'CANCELLED'),
      line('c', '2026-11-09T02:05:00Z', 'draft'),
      line('d', '2026-11-09T02:05:00Z', null),
    ], PLAN)).toEqual([]);
  });

  it('names each line once', () => {
    expect(soLinesOrderedSincePlan([
      line('a', '2026-11-09T02:05:00Z', 'SUBMITTED'),
      line('a', '2026-11-09T02:06:00Z', 'APPROVED'),
    ], PLAN)).toEqual(['a']);
  });
});

describe('parsePlanAsOf', () => {
  it('reads an ISO timestamp and skips anything else', () => {
    expect(parsePlanAsOf('2026-11-09T02:00:00.000Z')).toBe(PLAN);
    expect(parsePlanAsOf(undefined)).toBeNull();
    expect(parsePlanAsOf(null)).toBeNull();
    expect(parsePlanAsOf('')).toBeNull();
    expect(parsePlanAsOf('yesterday-ish')).toBeNull();
  });
});

describe('loadSoLinesOrderedSincePlan', () => {
  it('reads one company only, newer than the plan, and fails closed on a read error', async () => {
    const calls: Array<[string, unknown, unknown]> = [];
    const q = (result: { data: unknown; error: unknown }) => {
      const b: Record<string, unknown> = {};
      for (const m of ['from', 'select', 'order']) b[m] = () => b;
      b.eq = (col: string, v: unknown) => { calls.push(['eq', col, v]); return b; };
      b.in = (col: string, v: unknown) => { calls.push(['in', col, v]); return b; };
      b.gt = (col: string, v: unknown) => { calls.push(['gt', col, v]); return b; };
      b.range = () => Promise.resolve(result);
      return b;
    };
    const ok = q({ data: [line('a', '2026-11-09T02:05:00Z', 'SUBMITTED')], error: null });
    expect(await loadSoLinesOrderedSincePlan(ok, 2, ['a', 'a'], PLAN)).toEqual(['a']);
    expect(calls).toContainEqual(['eq', 'company_id', 2]);
    expect(calls).toContainEqual(['gt', 'created_at', '2026-11-09T02:00:00.000Z']);

    const bad = q({ data: null, error: { message: 'boom' } });
    await expect(loadSoLinesOrderedSincePlan(bad, 2, ['a'], PLAN)).rejects.toThrow(/mrp_plan_freshness_read_failed/);
  });
});

describe('POST /from-sos wiring', () => {
  const src = readFileSync(new URL('../src/scm/routes/mfg-purchase-orders.ts', import.meta.url), 'utf8');
  it('the convert core asks for the stale-plan refusal, and the route settles the outcome', () => {
    expect(src).toContain('mrpPlanStaleRefusal(supabase, activeCompanyId(c) ?? null, ids, fromMrp ? body.planAsOf : null)');
    const route = src.slice(src.indexOf("mfgPurchaseOrders.post('/from-sos'"));
    expect(route.slice(0, route.indexOf('\n});'))).toContain('settleFromSosForMrp(c, activeCompanyId(c) ?? null, out)');
  });
});

describe('settleFromSosForMrp', () => {
  const ctx = () => {
    const headers: Record<string, string> = {};
    return { headers, c: { header: (k: string, v: string) => { headers[k] = v; }, get: () => ({}), env: {} } };
  };
  it('releases the idempotency claim on a refusal that wrote nothing, never on a created PO', () => {
    for (const error of FROM_SOS_NO_WRITE_REFUSALS) {
      const t = ctx();
      settleFromSosForMrp(t.c, 1, { status: 409, body: { error } });
      expect(Object.values(t.headers), error).toHaveLength(1);
    }
    expect(FROM_SOS_NO_WRITE_REFUSALS).toContain('qty_exceeds_remaining');
    const ok = ctx();
    settleFromSosForMrp(ok.c, 99, { status: 201, body: { total: 1 } });
    expect(ok.headers).toEqual({});
    const other = ctx();
    settleFromSosForMrp(other.c, 1, { status: 500, body: { error: 'items_insert_failed' } });
    expect(other.headers).toEqual({});
  });

  it('an over-ordered convert names every such line, not only the first', () => {
    const src = readFileSync(new URL('../src/scm/routes/mfg-purchase-orders.ts', import.meta.url), 'utf8');
    const core = src.slice(src.indexOf('export async function convertSosToPosCore('), src.indexOf("mfgPurchaseOrders.post('/from-sos'"));
    expect(core).toContain('overRemaining.push({ soItemId: p.soItemId, soDocNo: row.doc_no ?? null, itemCode: row.item_code ?? null, requested: p.qty, remaining })');
    expect(core).toContain('lines: overRemaining,');
  });

  it('every released refusal is returned by the convert core before its first write', () => {
    const src = readFileSync(new URL('../src/scm/routes/mfg-purchase-orders.ts', import.meta.url), 'utf8');
    const start = src.indexOf('export async function convertSosToPosCore(');
    const core = src.slice(start, src.indexOf("mfgPurchaseOrders.post('/from-sos'"));
    const writes = ['.insert(', '.update(', '.upsert(', '.delete(', '.rpc(']
      .map((w) => core.indexOf(w)).filter((i) => i >= 0);
    const firstWrite = Math.min(...writes);
    expect(firstWrite).toBeGreaterThan(0);
    const returnedAt: Record<string, string> = {
      mrp_plan_stale: 'mrpPlanStaleRefusal(',
      mrp_plan_check_failed: 'mrpPlanStaleRefusal(',
      so_not_orderable: 'soNotOrderableResponse(',
    };
    for (const error of FROM_SOS_NO_WRITE_REFUSALS) {
      const marker = returnedAt[error] ?? `error: '${error}'`;
      const at = core.indexOf(marker);
      expect(at, error).toBeGreaterThan(0);
      expect(core.lastIndexOf(marker), error).toBeLessThan(firstWrite);
    }
  });
});

describe('fromSosOutcomeLog', () => {
  it('names the refusal and what it pointed at, and stays silent when a PO was created', () => {
    expect(fromSosOutcomeLog({ status: 409, body: { error: 'so_has_po', poNumbers: ['HC-PO-2610-410'] } }))
      .toBe('[po-from-sos] refused 409 so_has_po pos=HC-PO-2610-410');
    expect(fromSosOutcomeLog({ status: 409, body: { error: 'so_not_orderable', soDocNo: 'HC-SO-1' } }))
      .toBe('[po-from-sos] refused 409 so_not_orderable so=HC-SO-1');
    expect(fromSosOutcomeLog({ status: 409, body: { error: 'mrp_plan_stale', soItemIds: ['a', 'b'] } }))
      .toBe('[po-from-sos] refused 409 mrp_plan_stale lines=2');
    expect(fromSosOutcomeLog({ status: 400, body: { error: 'missing_bindings', itemCodes: ['SOF-1'] } }))
      .toBe('[po-from-sos] refused 400 missing_bindings items=SOF-1');
    expect(fromSosOutcomeLog({ status: 500, body: {} })).toBe('[po-from-sos] refused 500 unknown');
    expect(fromSosOutcomeLog({ status: 201, body: { total: 0, dropped: [{ reason: 'po_header_insert_failed' }] } }))
      .toBe('[po-from-sos] created 0 dropped=po_header_insert_failed');
    expect(fromSosOutcomeLog({ status: 201, body: { total: 2 } })).toBeNull();
    expect(fromSosOutcomeLog({ status: 200, body: { added: 1 } })).toBeNull();
  });

  it('settle writes that line to the log', () => {
    const seen: unknown[] = [];
    const warn = console.warn;
    console.warn = (m: unknown) => { seen.push(m); };
    try {
      settleFromSosForMrp({ header: () => {}, get: () => ({}), env: {} }, 1, { status: 409, body: { error: 'so_has_po', poNumbers: ['P1'] } });
    } finally { console.warn = warn; }
    expect(seen).toEqual(['[po-from-sos] refused 409 so_has_po pos=P1']);
  });
});
