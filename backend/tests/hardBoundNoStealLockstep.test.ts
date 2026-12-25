// ----------------------------------------------------------------------------
// Lockstep alarm for the hard-bound no-steal guard (20261204T1200).
//
// The SQL (fn_hard_bound_held_qty, fn_hard_bound_lot_free_qty,
// fn_consume_fifo_unheld, and their two callers fn_inventory_movement_fifo and
// fn_reconcile_uncosted_out) cannot run in this pool; the pure mirror is
// src/scm/lib/hard-bound-lot-hold.ts. This test reads the NEWEST definition of
// each function from the migration tree (by content, never by number) and fails
// when the SQL's rule drifts from the TypeScript's: the five categories, the
// dead order statuses, the delivered DO statuses, the company, and where the
// guard is wired in (companies 1 and 2 since 20261217T1710). Runtime behaviour on real Postgres:
// tests-pg/hardBoundNoSteal.pg.test.ts.
// ----------------------------------------------------------------------------
import { describe, expect, test } from 'vitest';
import { C2_ORDER_BOUND_GROUPS, DINING_BOUND_COMPANY_ID, HARD_BOUND_GROUPS, HARD_BOUND_COMPANY_ID, isBoundLineForCompany, isHardBoundLine } from '../src/scm/lib/so-stock-allocation';
import { GUARDED_COMPANIES } from '../src/scm/lib/hard-bound-lot-hold';
import { SO_LINK_DEAD_STATUSES } from '../src/scm/lib/release-so-po-allocations';
import { DO_NOT_DELIVERED_STATES } from '../src/scm/shared/do-shipped-states';

const MIGRATIONS = import.meta.glob('../src/db/migrations-pg/*.sql', {
  query: '?raw', import: 'default', eager: true,
}) as Record<string, string>;

/** The newest CREATE OR REPLACE block of scm.<name> (header comments skipped: anchored at line start). */
function newest(name: string): string {
  let found: string | null = null;
  const re = new RegExp(`^CREATE OR REPLACE FUNCTION scm\\.${name}\\(`, 'm');
  for (const path of Object.keys(MIGRATIONS).sort()) {
    const body = (MIGRATIONS[path] ?? '').replace(/\r\n/g, '\n');
    const m = re.exec(body);
    if (!m) continue;
    const open = body.indexOf('$function$', m.index);
    const close = body.indexOf('$function$;', open + 10);
    found = body.slice(m.index, close + '$function$;'.length);
  }
  if (!found) throw new Error(`no migration defines scm.${name}`);
  return found;
}

describe('hard-bound no-steal: SQL in lockstep with hard-bound-lot-hold.ts', () => {
  test('the migration tree is visible', () => {
    expect(Object.keys(MIGRATIONS).length).toBeGreaterThan(100);
  });

  test('fn_hard_bound_held_qty binds exactly the five hard-bound categories', () => {
    const sql = newest('fn_hard_bound_held_qty');
    const m = /LOWER\(COALESCE\(s\.item_group::text, ''\)\) IN \(([^)]*)\)/.exec(sql);
    expect(m, 'category IN-list not found').not.toBeNull();
    const groups = m![1]!.split(',').map((g) => g.trim().replace(/^'|'$/g, '')).sort();
    expect(groups).toEqual([...HARD_BOUND_GROUPS].sort());
    // The fifth: (SP) mattress, by the same suffix isHardBoundLine reads.
    expect(sql).toContain("LOWER(COALESCE(s.item_group::text, '')) = 'mattress' AND COALESCE(s.item_code, '') ~* '\\(SP\\)\\s*$'");
    expect(isHardBoundLine('mattress', 'XYZ MATT (SP)')).toBe(true);
    expect(isHardBoundLine('mattress', 'XYZ MATT (K)')).toBe(false);
  });

  test('live = not cancelled, order not dead, owed = qty less delivered DOs', () => {
    const sql = newest('fn_hard_bound_held_qty');
    expect(sql).toContain('COALESCE(s.cancelled, FALSE) = FALSE');
    const dead = /UPPER\(COALESCE\(so\.status::text, ''\)\) NOT IN \(([^)]*)\)/.exec(sql);
    expect(dead![1]!.split(',').map((s) => s.trim().replace(/^'|'$/g, '')).sort()).toEqual([...SO_LINK_DEAD_STATUSES].sort());
    const notDelivered = /UPPER\(COALESCE\(d\.status::text, ''\)\) NOT IN \(([^)]*)\)/.exec(sql);
    expect(notDelivered![1]!.split(',').map((s) => s.trim().replace(/^'|'$/g, '')).sort()).toEqual([...DO_NOT_DELIVERED_STATES].sort());
    expect(sql).toContain('s.doc_no NOT IN (SELECT o.doc_no FROM own_so o)');
    expect(sql).toContain('LEAST(x.held, x.received_qty)');
  });

  test('companies 1 and 2, each on its own lots and lines', () => {
    expect(HARD_BOUND_COMPANY_ID).toBe(1);
    expect(DINING_BOUND_COMPANY_ID).toBe(2);
    expect([...GUARDED_COMPANIES].sort()).toEqual([1, 2]);
    const held = newest('fn_hard_bound_held_qty');
    expect(held).toContain('p_company_id integer');
    expect(held).toContain('po.company_id = p_company_id');
    expect(held).toContain('a.company_id = p_company_id');
    expect(held).toContain('s.company_id = p_company_id');
    const free = newest('fn_hard_bound_lot_free_qty');
    expect(free).toContain('IF v_lot.company_id IS NULL OR v_lot.company_id NOT IN (1, 2) OR v_lot.batch_no IS NULL THEN');
    expect(free).toContain('v_held := fn_hard_bound_held_qty(v_lot.batch_no, v_lot.item_code, p_exclude_do_id, v_lot.company_id::integer);');
    expect(free).toContain('AND l.company_id = v_lot.company_id');
    expect(free).toContain('RETURN LEAST(v_lot.qty_remaining, GREATEST(0, v_onhand - v_held));');
  });

  test('company 2 holds what isBoundLineForCompany binds: dining, and with c2_order_bound every Houzs-bound group', () => {
    const held = newest('fn_hard_bound_held_qty');
    const c2 = held.slice(held.indexOf('OR (p_company_id = 2'));
    expect(c2).toContain("LOWER(COALESCE(s.item_group::text, '')) = 'dining'");
    const m = /COALESCE\(s\.c2_order_bound, FALSE\) AND LOWER\(COALESCE\(s\.item_group::text, ''\)\) IN \(([^)]*)\)/.exec(c2);
    expect(m, 'c2_order_bound IN-list not found').not.toBeNull();
    expect(m![1]!.split(',').map((g) => g.trim().replace(/^'|'$/g, '')).sort()).toEqual([...HARD_BOUND_GROUPS].sort());
    expect(c2).toContain("COALESCE(s.c2_order_bound, FALSE) AND LOWER(COALESCE(s.item_group::text, '')) = 'mattress' AND COALESCE(s.item_code, '') ~* '\\(SP\\)\\s*$'");
    expect([...C2_ORDER_BOUND_GROUPS].sort()).toEqual([...HARD_BOUND_GROUPS, 'mattress'].sort());
    expect(isBoundLineForCompany(2, 'dining', 'X', false)).toBe(true);
    expect(isBoundLineForCompany(2, 'bedframe', 'X', true)).toBe(true);
    expect(isBoundLineForCompany(2, 'bedframe', 'X', false)).toBe(false);
    expect(isBoundLineForCompany(2, 'fabric_accessory', 'X', true)).toBe(true);
    expect(isBoundLineForCompany(2, 'mattress', 'X (SP)', true)).toBe(true);
    expect(isBoundLineForCompany(2, 'mattress', 'X (Q)', true)).toBe(false);
  });

  test('retro-cover takes a lot only up to its free qty', () => {
    const sql = newest('fn_reconcile_uncosted_out');
    expect(sql).toContain('v_take := LEAST(fn_hard_bound_lot_free_qty(v_lot.id, v_out.source_doc_id), v_short);');
    expect(sql).toContain('CONTINUE WHEN v_take <= 0;');
    expect(sql).not.toContain('v_take := LEAST(v_lot.qty_remaining, v_short);');
  });

  test('the FIFO trigger guards the plain fallback of a company-1 or company-2 DO OUT only', () => {
    const sql = newest('fn_inventory_movement_fifo');
    const outBranch = sql.slice(sql.indexOf("ELSIF NEW.movement_type = 'OUT' THEN"), sql.indexOf("ELSIF NEW.movement_type = 'ADJUSTMENT' THEN"));
    const adjBranch = sql.slice(sql.indexOf("ELSIF NEW.movement_type = 'ADJUSTMENT' THEN"));
    expect(outBranch).toContain("IF v_short > 0 AND NEW.source_doc_type = 'DO' AND COALESCE(NEW.company_id, 1) IN (1, 2) THEN");
    expect(outBranch).toContain('FROM fn_consume_fifo_unheld(');
    expect(outBranch).toContain('ELSIF v_short > 0 THEN');
    // The exact-batch pass and every other movement are untouched.
    expect(outBranch).toContain('FROM fn_consume_fifo_batch(');
    expect(adjBranch).not.toContain('fn_consume_fifo_unheld');
  });

  test('fn_consume_fifo_unheld is fn_consume_fifo plus the free-qty cap, nothing else', () => {
    const plain = newest('fn_consume_fifo');
    const unheld = newest('fn_consume_fifo_unheld');
    const norm = (s: string) => s
      .replace(/fn_consume_fifo_unheld/g, 'fn_consume_fifo')
      .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('--'));
    const a = norm(plain);
    const b = norm(unheld).filter((l) => l !== 'CONTINUE WHEN v_take <= 0;');
    const i = a.indexOf('v_take := LEAST(v_lot.qty_remaining, v_remaining);');
    const j = b.indexOf('v_take := LEAST(fn_hard_bound_lot_free_qty(v_lot.id, p_source_doc_id), v_remaining);');
    expect(i).toBeGreaterThan(0);
    expect(j).toBe(i);
    expect([...b.slice(0, j), ...b.slice(j + 1)]).toEqual([...a.slice(0, i), ...a.slice(i + 1)]);
  });
});
