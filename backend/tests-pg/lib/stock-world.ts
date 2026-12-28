/* The real stock database for route-level tests: the committed schema export,
 * then the LATEST definition of every stock function, view, trigger and unique
 * index read out of migrations-pg (never a copy typed here), and a
 * PostgREST-shaped client over it. */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { expect } from 'vitest';
import { autocommitClient } from './autocommit-client';

const migrationsDir = fileURLToPath(new URL('../../src/db/migrations-pg/', import.meta.url));
const baseline = fileURLToPath(new URL('../../scripts/scm-schema/2990s-full-schema.sql', import.meta.url));

/** timestamptz / date as the strings PostgREST answers with, bigint as a number. */
export function connect(url: string, max = 1): Sql {
  const parsed = new URL(url);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('PG tests refuse a non-local TEST_DATABASE_URL');
  if (parsed.pathname !== '/houzs_test') throw new Error('PG tests require the disposable houzs_test database');
  return postgres(url, {
    max,
    onnotice: () => {},
    types: {
      stamp: { to: 1184, from: [1082, 1114, 1184], serialize: (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)), parse: (v: string) => v },
      big: { to: 20, from: [20, 1700], serialize: (v: unknown) => String(v), parse: (v: string) => Number(v) },
    },
  }) as unknown as Sql;
}

/** The last definition of each function / view across migrations-pg, in apply order. */
async function latestBlocks(names: Array<{ kind: 'FUNCTION' | 'VIEW'; name: string; args?: RegExp }>): Promise<string[]> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
  const found = new Array<string>(names.length).fill('');
  for (const file of files) {
    const text = await readFile(join(migrationsDir, file), 'utf8');
    names.forEach((n, i) => {
      const head = new RegExp(`^CREATE (?:OR REPLACE )?${n.kind} scm\\.${n.name}\\b`, 'gim');
      for (let m = head.exec(text); m; m = head.exec(text)) {
        const rest = text.slice(m.index);
        let block: string;
        if (n.kind === 'VIEW') block = rest.slice(0, rest.indexOf(';') + 1);
        else {
          const open = /\$(\w*)\$/.exec(rest)!;
          const close = rest.indexOf(open[0], open.index + open[0].length);
          block = rest.slice(0, rest.indexOf(';', close) + 1);
        }
        if (!n.args || n.args.test(block.slice(0, block.indexOf('\n')))) found[i] = block;
      }
    });
  }
  return names.map((n, i) => {
    if (!found[i]) throw new Error(`no definition of scm.${n.name} in migrations-pg`);
    return found[i]!;
  });
}

const fn = (name: string, args?: RegExp) => ({ kind: 'FUNCTION' as const, name, args });

export async function installStockSchema(sql: Sql): Promise<void> {
  await sql.unsafe('DROP SCHEMA IF EXISTS scm CASCADE');
  await sql.unsafe(`CREATE SCHEMA scm;
    DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF; END $$;`);
  const ddl = (await readFile(baseline, 'utf8')).replaceAll('"public".', '"scm".').replaceAll('--> statement-breakpoint', '');
  await sql.begin(async (tx) => {
    await tx.unsafe('SET LOCAL search_path TO scm, public');
    await tx.unsafe(ddl);
  });
  /* Columns the export predates. A few (the header warehouse_id, rack_id) have no
   * ADD COLUMN in migrations-pg at all. */
  const added: Record<string, string> = {
    inventory_movements: 'company_id bigint, variants jsonb, description2 text, movement_date date, reason_code text, correction_seq smallint, reverses_movement_id uuid',
    inventory_lots: 'company_id bigint',
    inventory_lot_consumptions: 'company_id bigint',
    warehouses: 'company_id bigint, is_showroom boolean, venue_name text, type text NOT NULL DEFAULT \'warehouse\', stock_bucket text, city text, country text, latitude double precision, longitude double precision, postcode text, state text',
    suppliers: 'company_id bigint, address1 text, address2 text, address3 text, address4 text, bank_account_name text, bank_account_no text, bank_name text, city text, email2 text, email3 text, exemption_no text, for_purchasing boolean, nature_of_business text, phone2 text, registration_no text',
    mfg_products: 'company_id bigint, barcode text, cost_pct_bp integer, pos_tier_prices jsonb',
    grns: 'company_id bigint, exchange_rate numeric DEFAULT 1, allocation_method text, migrated_no_stock boolean DEFAULT false, linked_ac_docno text, linked_ac_gr_docno text, on_hold boolean DEFAULT false, hold_reason text, held_at timestamptz, held_by uuid, warehouse_id uuid',
    grn_items: 'company_id bigint, rack_id uuid, allocated_charge_centi integer, linked_ac_dtlkey bigint, zero_cost_ack boolean, zero_cost_reason text, zero_cost_ack_by uuid, zero_cost_ack_at timestamptz, returned_closed_qty integer DEFAULT 0, version integer DEFAULT 1',
    delivery_orders: 'company_id bigint, delivery_type text, is_dropship boolean DEFAULT false, migrated_no_stock boolean DEFAULT false, linked_ac_docno text, on_hold boolean DEFAULT false, pod_photo_keys text[], customer_delivered_date date, qr_revoked_at timestamptz, em_delivery_status text, amended_delivery_date date, arrival_at timestamptz, arrives_em_warehouse_date date, bs_delivery_date date, bs_remarks text, consignment_no text, ctn text, delivery_state text, delivery_substatus text, departure_at timestamptz, do_email_sent_at text, em_delivered_date date, esb_remarks text, eta_arriving_port text, etd_port_klang date, held_at timestamptz, held_by uuid, hold_reason text, pod_accuracy_m double precision, pod_completed_msg_sent_at text, pod_lat double precision, pod_lng double precision, pod_located_at timestamptz, qr_token text, shipout_date date, time_confirmed boolean, time_range text, vessel_voyage text, warehouse_id uuid',
    delivery_order_items: 'company_id bigint, ac_substituted boolean, committed_batch_strict boolean, committed_po_batch_no text, committed_variant_key text, linked_ac_dtlkey bigint, photo_urls text[], rack_id uuid, ship_cost_centi bigint, shipped_from jsonb, warehouse_id uuid',
    mfg_sales_orders: 'company_id bigint, ac_to_po_no text, access_staff_ids uuid[], amend_date_from_customer date, amend_reason text, amend_reason_from_customer text, amended_delivery_date date, attention text, collaborator_staff_ids uuid[], customer_birthday date, customer_gender text, customer_race text, delivery_address1 text, delivery_address2 text, delivery_address3 text, delivery_address4 text, delivery_message_status text, delivery_state text, display_term text, disposal_request text, dp_remark text, edit_lease_expires_at timestamptz, edit_lease_token text, edit_lease_user_id bigint, fair_date date, fair_match text, fair_put_aside_at timestamptz, fair_put_aside_by text, held_at timestamptz, held_by uuid, hold_reason text, house_type text, linked_ac_docno text, on_hold boolean, possession_date date, project_id integer, receipt_image_key text, referral text, replacement_disposal text, revision integer, slip_image_key text, venue_source text, version integer, vp_brand text, warehouse_id uuid',
    mfg_sales_order_items: 'company_id bigint, c2_order_bound boolean, cost_day date, cost_pct_bp integer, cost_typed_sen integer, linked_ac_dtlkey bigint, no_cost_marked_at timestamptz, no_cost_marked_by uuid, no_cost_marked_by_name text, set_cost_day date',
    purchase_orders: 'company_id bigint, attention text, display_term text, held_at timestamptz, held_by uuid, hold_reason text, linked_ac_docno text, linked_ac_grn_docnos text[], linked_ac_pinv_docnos text[], on_hold boolean, po_email_sent_at text, po_email_sent_to text, revision integer, version integer',
    purchase_order_items: 'company_id bigint, batch_no text, line_delivery_date_overridden boolean, line_no integer, linked_ac_dtlkey bigint, photo_urls text[]',
    warehouse_racks: 'company_id bigint, zone text',
    warehouse_rack_items: 'company_id bigint, variant_key text, source_grn_id uuid, stock_take_line_id uuid',
    warehouse_rack_movements: 'company_id bigint, variant_key text',
    purchase_invoices: 'company_id bigint, exchange_rate numeric(14,6), held_at timestamptz, held_by uuid, hold_reason text, linked_ac_docno text, migrated_no_stock boolean, on_hold boolean',
    purchase_returns: 'company_id bigint',
    purchase_invoice_items: 'company_id bigint, allocated_charge_centi integer, linked_ac_dtlkey bigint, po_unit_price_sen integer',
    purchase_return_items: 'company_id bigint',
    staff: 'company_id bigint, user_id integer, showroom_warehouse_id uuid',
    stock_adjustment_lines: 'rack_id uuid',
  };
  /* Tables the export predates, from the migrations that create and widen them. */
  const files = await readdir(migrationsDir);
  for (const suffix of ['_scm_entity_audit_log.sql', '_scm_stock_adjustments.sql', '_scm_stock_adjustment_from_stock_take.sql',
    '_scm_stock_adjustment_cancel.sql', '_scm_dead_stock_ds_numbers.sql', '_scm_dead_stock_ds_sets.sql', '_audit_real_operator_and_acting_staff.sql', '_scm_history_actor_user_id.sql']) {
    const file = files.find((f) => f.endsWith(suffix))!;
    const body = await readFile(join(migrationsDir, file), 'utf8');
    const statements = body.match(/^(?:CREATE TABLE|ALTER TABLE)[\s\S]*?;/gim) ?? [];
    for (const st of statements.filter((x) => /(entity_audit_log|stock_adjustment|dead_stock)/.test(x))) {
      await sql.unsafe(st.replace(/\s+REFERENCES public\.companies\(id\)/gi, ''));
    }
  }
  for (const [table, cols] of Object.entries(added)) {
    await sql.unsafe(`ALTER TABLE IF EXISTS scm.${table} ${cols.split(/,\s*(?=[a-z_0-9]+ )/).map((c) => `ADD COLUMN IF NOT EXISTS ${c}`).join(', ')}`);
  }
  await sql.unsafe('ALTER TABLE scm.grns ALTER COLUMN purchase_order_id DROP NOT NULL');
  const blocks = await latestBlocks([
    fn('fn_consume_fifo'), fn('fn_consume_fifo_batch'), fn('fn_consume_fifo_unheld'),
    fn('fn_restore_reversed_removal'), fn('fn_consume_reversed_addition'),
    fn('fn_hard_bound_held_qty', /p_company_id/), fn('fn_hard_bound_lot_free_qty'),
    fn('fn_inventory_movement_fifo'),
    fn('fn_return_do_units_at_cost'), fn('fn_reverse_do_out'), fn('fn_reverse_dropship_do_out'),
    fn('fn_retire_do_stock_cycle'), fn('fn_do_bucket_short'), fn('fn_reconcile_uncosted_out'),
    { kind: 'VIEW', name: 'inventory_balances' }, { kind: 'VIEW', name: 'v_inventory_lots_open' },
  ]);
  await sql.unsafe('SET check_function_bodies = off');
  await sql.unsafe('DROP VIEW IF EXISTS scm.inventory_balances, scm.v_inventory_lots_open CASCADE');
  for (const b of blocks) await sql.unsafe(b);
  await sql.unsafe(`CREATE TRIGGER trg_inventory_movement_fifo AFTER INSERT ON scm.inventory_movements
    FOR EACH ROW EXECUTE FUNCTION scm.fn_inventory_movement_fifo()`);
  const seq = (await readdir(migrationsDir)).filter((f) => f.endsWith('_scm_inv_mov_correction_seq.sql'));
  const index = (await readFile(join(migrationsDir, seq[0]!), 'utf8')).match(/CREATE UNIQUE INDEX IF NOT EXISTS uq_inv_mov_do_source_v2[\s\S]*?;/)![0];
  await sql.unsafe(index.replace(/\bproduct_code\b/g, 'item_code'));
}

/** The client a route holds: PostgREST-shaped, each statement its own commit, rpc by argument NAME. */
export function restClient(sql: Sql) {
  const tables = autocommitClient(sql);
  return {
    from: tables.from,
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      const keys = Object.keys(args).filter((k) => args[k] !== undefined);
      try {
        const rows = await sql.unsafe(`SELECT * FROM scm.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`, keys.map((k) => args[k]) as never[]);
        const scalar = rows.length === 1 && Object.keys(rows[0]!).join() === name;
        return { data: scalar ? (rows[0] as Record<string, unknown>)[name] : [...rows], error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message, code: (e as { code?: string }).code } };
      }
    },
  };
}

export type Lot = { id: string; wh: string; item: string; batch: string | null; cost: number; received: number; left: number };

export const allLots = async (sql: Sql, company: number): Promise<Lot[]> => [...await sql<Lot[]>`
  SELECT id::text, warehouse_id::text AS wh, item_code AS item, batch_no AS batch, unit_cost_sen AS cost,
         qty_received AS received, qty_remaining AS left
    FROM scm.inventory_lots WHERE company_id = ${company} ORDER BY received_at, id`];

/** Open stock as "warehouse/item/batch @cost" -> units: what is where, at what cost. */
export async function onHand(sql: Sql, company: number, names: Record<string, string>): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const l of await allLots(sql, company)) {
    if (l.left === 0) continue;
    const k = `${names[l.wh] ?? l.wh}/${l.item}/${l.batch ?? '-'} @${l.cost}`;
    out[k] = (out[k] ?? 0) + l.left;
  }
  return out;
}

export async function totals(sql: Sql, company: number): Promise<{ qty: number; value: number }> {
  const lots = await allLots(sql, company);
  return { qty: lots.reduce((s, l) => s + l.left, 0), value: lots.reduce((s, l) => s + l.left * l.cost, 0) };
}

/** The three books agree: balance (movements) = open lots, and the ledger's cost = the lots' value. */
export async function expectBooksAgree(sql: Sql, company: number): Promise<void> {
  const balances = await sql<Array<{ k: string; qty: number }>>`
    SELECT warehouse_id::text || '/' || item_code AS k, sum(qty)::int AS qty
      FROM scm.inventory_balances WHERE company_id = ${company} GROUP BY 1 HAVING sum(qty) <> 0 ORDER BY 1`;
  const open = await sql<Array<{ k: string; qty: number }>>`
    SELECT warehouse_id::text || '/' || item_code AS k, sum(qty_remaining)::int AS qty
      FROM scm.inventory_lots WHERE company_id = ${company} GROUP BY 1 HAVING sum(qty_remaining) <> 0 ORDER BY 1`;
  expect([...balances], 'movement balance = open lots').toEqual([...open]);
  const [ledger] = await sql<Array<{ value: number }>>`
    SELECT coalesce(sum(CASE WHEN movement_type = 'OUT' OR (movement_type = 'ADJUSTMENT' AND qty < 0)
                             THEN -total_cost_sen ELSE total_cost_sen END), 0)::int AS value
      FROM scm.inventory_movements WHERE company_id = ${company}`;
  expect(ledger!.value, 'movement cost = lot value').toBe((await totals(sql, company)).value);
}

export const movementCount = async (sql: Sql): Promise<number> =>
  (await sql<Array<{ n: number }>>`SELECT count(*)::int AS n FROM scm.inventory_movements`)[0]!.n;
