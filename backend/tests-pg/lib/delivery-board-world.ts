import type { Sql } from 'postgres';
import type { Row } from '../../src/scm/lib/fake-postgrest';

/* The Delivery Planning board at production size, deterministic. Sized from the
   live board read on 16 Dec 2026 (bands 1-5, one company): 2,584 SO rows of which
   1,432 are status DELIVERED, plus 260 with no date at all (a guess: the live
   head was twice this world's), dining lines on one order in 23 (and a first
   dining line on another), 1,860 DOs, ~1,050 project legs, ~110 service-case
   legs, ~120 DP jobs; text values as wide as the live rows. Today is 2026-11-10,
   the bands fixture's clock. */

function prng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STATES: Array<[string, string]> = [
  ['Selangor', 'Malaysia'], ['Selangor', 'Malaysia'], ['Selangor', 'Malaysia'], ['Kuala Lumpur', 'Malaysia'], ['Kuala Lumpur', 'Malaysia'],
  ['Negeri Sembilan', 'Malaysia'], ['Johor', 'Malaysia'], ['Johor', 'Malaysia'], ['Melaka', 'Malaysia'], ['Pulau Pinang', 'Malaysia'],
  ['Perak', 'Malaysia'], ['Kedah', 'Malaysia'], ['Pahang', 'Malaysia'], ['Sabah', 'Malaysia'], ['Sarawak', 'Malaysia'], ['Singapore', 'Singapore'],
];
const REGION_OF: Record<string, string> = {
  Selangor: 'r-kl', 'Kuala Lumpur': 'r-kl', 'Negeri Sembilan': 'r-kl', Johor: 'r-s', Melaka: 'r-s', 'Pulau Pinang': 'r-n',
  Perak: 'r-n', Kedah: 'r-n', Pahang: 'r-e', Sabah: 'r-em', Sarawak: 'r-em', Singapore: 'r-sg',
};
const NAMES = ['Tan Wei Ming', 'Siti Nurhaliza', 'Lim Kah Hoe', 'Muthu Raj', 'Chong Mei Ling', 'Ahmad Faizal', 'Wong Siew Lan', 'Nur Aisyah'];
const STREETS = ['Jalan SS 2/24', 'Lorong Bukit Bintang 3', 'Jalan Ampang Hilir', 'Persiaran Gurney 12', 'Jalan Tun Razak', 'Jalan Setia Prima U13/S'];
const GROUPS: Array<[string, string]> = [['SOFA', 'SF'], ['SOFA', 'SF'], ['BEDFRAME', 'BF'], ['MATTRESS', 'MT'], ['ACCESSORY', 'AC'], ['ACCESSORY', 'AC'], ['SERVICE', 'SV']];
const VENUES = ['Mid Valley Exhibition Centre', 'Sunway Pyramid Convention', 'KLCC Hall 4', 'Penang Spice Arena', 'Setia City Convention Centre'];

export function deliveryBoardWorld(): Record<string, Row[]> {
  const r = prng(0x2f6e2b1);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const day = (n: number) => new Date(Date.UTC(2026, 10, 10) + n * 86_400_000).toISOString().slice(0, 10);
  const uuid = (kind: number, i: number) => `${kind.toString(16).padStart(2, '0')}${i.toString(16).padStart(6, '0')}-1d2c-4e5f-8a9b-${((i * 2654435761) % 2 ** 40).toString(16).padStart(12, '0')}`;
  const warehouses = [0, 1, 2].map((i) => ({ id: uuid(1, i), code: `WH${i + 1}`, name: `Warehouse ${i + 1}` }));
  const t: Record<string, Row[]> = {
    warehouses, drivers: [{ id: 'drv-1', user_id: 77 }], helpers: [],
    delivery_planning_regions: [['r-kl', 'KL'], ['r-n', 'NORTHERN'], ['r-s', 'SOUTHERN'], ['r-e', 'EAST_COAST'], ['r-em', 'EAST_MY'], ['r-sg', 'SINGAPORE']]
      .map(([id, code], i) => ({ id, code, name: code, sort_order: i + 1, active: true, company_id: 1 })),
    state_delivery_regions: Object.entries(REGION_OF).map(([state, region], i) => ({ id: i + 1, state_key: state, country: state === 'Singapore' ? 'Singapore' : 'Malaysia', region_id: region })),
    mfg_sales_orders: [], mfg_sales_order_items: [], mfg_products: [], delivery_orders: [], delivery_order_items: [], delivery_returns: [],
    delivery_return_items: [], trip_stops: [], trips: [], delivery_order_crew: [], purchase_order_items: [], purchase_orders: [],
    mfg_sales_orders_with_payment_totals: [], sales_orders: [], dp_orders: [],
    projects: [], project_venues: [], users: [], lorries: [], assr_cases: [], assr_case_address: [], assr_case_legs: [], autocount_delivery_orders: [],
  };
  const products = new Map<string, Row>();
  let doN = 0; let lineN = 0;
  for (let i = 0; i < 2584; i += 1) {
    const delivered = i < 1432;
    const doc = `HC-SO-${2500 + Math.floor(i / 300)}-${String(i).padStart(4, '0')}`;
    const [state, country] = pick(STATES);
    const due = r() < 0.04 ? null : day(delivered ? -1 - Math.floor(r() * 420) : Math.floor(r() * 190) - 70);
    const ac = r() < 0.1 ? `AC-SO-${String(i).padStart(5, '0')}` : null;
    t.mfg_sales_orders!.push({
      doc_no: doc, company_id: 1, debtor_code: `C${1000 + (i % 900)}`, debtor_name: pick(NAMES), phone: `01${Math.floor(r() * 1e8)}`,
      status: delivered ? 'DELIVERED' : 'CONFIRMED', delivery_state: !delivered && r() < 0.25 ? 'PENDING_SCHEDULE' : null,
      agent: pick(['Jason', 'Mei', 'Kumar', 'Aina']), salesperson_id: uuid(2, i % 40), venue: r() < 0.5 ? pick(VENUES) : null,
      customer_state: state, customer_country: country, customer_delivery_date: due, sales_exemption_expiry: due,
      amend_date_from_customer: null, amended_delivery_date: due && r() < 0.25 ? day(Math.floor(r() * 120) - 30) : null,
      amend_reason: r() < 0.1 ? 'Customer renovation delayed' : null, amend_reason_from_customer: null,
      processing_date: due ?? day(-Math.floor(r() * 300)), so_date: day(-30 - Math.floor(r() * 400)),
      address1: `${1 + Math.floor(r() * 99)}, ${pick(STREETS)}`, address2: pick(['Taman Desa', 'Bandar Utama', 'Mont Kiara', null]),
      postcode: String(40000 + Math.floor(r() * 50000)), building_type: pick(['Condo', 'Landed', null]), local_total_sen: Math.floor(r() * 2e6),
      balance_sen: delivered ? 0 : Math.floor(r() * 5e5), possession_date: null, house_type: pick(['New', 'Existing', null]),
      replacement_disposal: pick(['No', 'Yes', null]), referral: null, ref: `HC${10000 + i}`, customer_so_no: r() < 0.3 ? `PO-${i}` : null,
      delivery_message_status: pick(['SENT', 'CONFIRMED', null]), disposal_request: null, dp_remark: r() < 0.15 ? 'Call before arrival' : null,
      linked_ac_docno: ac, customer_deliver_by_date: null,
    });
    t.mfg_sales_orders_with_payment_totals!.push({ doc_no: doc, balance_sen_live: Math.floor(r() * 5e5) });
    if (ac) t.sales_orders!.push({ doc_no: ac, company_id: 1, expiry_date: day(Math.floor(r() * 90) - 30), transfer_to: null });
    const lines: Row[] = [];
    for (let k = 0, n = 2 + Math.floor(r() * 6); k < n; k += 1) {
      const [group, prefix] = pick(GROUPS);
      const code = `${prefix}-${pick(['ARIA', 'BELLA', 'CORA', 'DANA', 'ELLA'])}-${pick(['2S', '3S', 'L', 'Q', 'K'])}`;
      products.set(code, { code, category: group, branding: pick(['AKEMI', 'HOUZS', null]), company_id: 1 });
      lines.push({
        id: uuid(3, lineN++), doc_no: doc, company_id: 1, item_group: group, item_code: code,
        stock_status: delivered || r() < 0.65 ? 'READY' : 'PENDING', cancelled: r() < 0.03, warehouse_id: pick(warehouses).id,
        branding: pick(['AKEMI', 'HOUZS', null]), created_at: `${day(-60)}T03:00:00.000Z`, line_no: k + 1, qty: r() < 0.2 ? 2 : 1,
      });
    }
    t.mfg_sales_order_items!.push(...lines);
    const doCount = delivered ? 1 : r() < 0.3 ? 1 : 0;
    for (let d = 0; d < doCount; d += 1) {
      const status = delivered ? 'DELIVERED' : pick(['ISSUED', 'LOADED', 'DRAFT', 'DELIVERED']);
      const id = uuid(4, doN++);
      const done = status === 'DELIVERED';
      t.delivery_orders!.push({
        id, do_number: `DO-2611-${String(doN).padStart(5, '0')}`, so_doc_no: doc, company_id: 1, status, driver_id: uuid(5, doN % 12),
        driver_name: pick(NAMES), vehicle: `VAB ${1000 + (doN % 50)}`, delivery_state: null, customer_delivery_date: due, do_date: due ?? day(0),
        delivered_at: done ? `${due ?? day(-1)}T06:30:00+00:00` : null, pod_r2_key: done ? `pod/2026/${id}.jpg` : null, pod_lat: done ? 3.1478 : null,
        time_range: pick(['9am-12pm', '2pm-5pm']), time_confirmed: true, arrival_at: done ? `${due ?? day(-1)}T05:50:00+00:00` : null,
        departure_at: done ? `${due ?? day(-1)}T06:40:00+00:00` : null, shipout_date: null, customer_delivered_date: null, eta_arriving_port: null,
        delivery_substatus: null, arrives_em_warehouse_date: null, em_delivery_status: null, consignment_no: null, vessel_voyage: null,
        etd_port_klang: null, bs_delivery_date: null, esb_remarks: null, bs_remarks: null, ctn: null, em_delivered_date: null,
        created_at: `${day(-20)}T02:00:00.000Z`,
      });
      for (const l of lines) {
        if (!delivered && r() < 0.5) continue;
        const unlinked = r() < 0.04;
        t.delivery_order_items!.push({ id: uuid(6, t.delivery_order_items!.length), delivery_order_id: id, so_item_id: unlinked ? null : l.id, item_code: l.item_code, qty: l.qty, parent: { status } });
      }
      if (r() < 0.6) {
        t.delivery_order_crew!.push({
          do_id: id, driver_1_id: uuid(5, doN % 12), driver_2_id: null, helper_1_id: uuid(7, doN % 9), helper_2_id: null, driver_1_name: pick(NAMES),
          driver_1_ic: '850101-14-5555', driver_1_contact: '0123456789', driver_2_name: null, helper_1_name: pick(NAMES), helper_2_name: null, lorry_plate: `VAB ${1000 + (doN % 50)}`,
        });
      }
      if (!done && r() < 0.5) {
        t.trips!.push({ id: uuid(8, doN), trip_no: `TR-${doN}`, trip_date: due ?? day(2), status: 'PLANNED' });
        t.trip_stops!.push({ id: doN, dp_no: `DP-${doN}`, do_id: id, trip_id: uuid(8, doN), stop_no: 1 + (doN % 6), eta_offset_s: 900 * (doN % 6) });
      }
    }
  }
  t.mfg_products = [...products.values()];
  for (const l of t.mfg_sales_order_items!) {
    const i = Number(String(l.doc_no).slice(-4));
    if (i % 23 === 0 || (i % 23 === 7 && l.line_no === 1)) l.item_group = 'DINING';
  }
  for (let i = 0; i < 260; i += 1) {
    const base = t.mfg_sales_orders![(i * 13) % 2584]!;
    t.mfg_sales_orders!.push({ ...base, doc_no: `HC-SO-UNDATED-${String(i).padStart(4, '0')}`, status: i % 3 ? 'CONFIRMED' : 'DELIVERED', customer_delivery_date: null, amended_delivery_date: null, processing_date: null });
  }
  const openLinked = t.delivery_order_items!.filter((l) => l.so_item_id).slice(-105);
  for (let i = 0; i < 15; i += 1) {
    const line = openLinked[i * 7]!;
    t.delivery_returns!.push({ id: `ret-${i}`, status: 'RECEIVED' });
    t.delivery_return_items!.push({ id: `ri-${i}`, delivery_return_id: `ret-${i}`, do_item_id: line.id, qty_returned: 1, parent: { status: 'RECEIVED' } });
  }
  for (let i = 0; i < 12; i += 1) t.users!.push({ id: 100 + i, name: NAMES[i % NAMES.length] });
  for (let i = 0; i < 8; i += 1) t.lorries!.push({ id: 200 + i, plate: `VAB ${1000 + i}` });
  VENUES.forEach((name, i) => t.project_venues!.push({ id: 300 + i, company_id: 1, name, active: true, postcode: String(50000 + i), city: 'Kuala Lumpur', state: pick(STATES)[0] }));
  const crewJson = () => JSON.stringify({ lorry_crew: [{ plate: `VAB ${1000 + Math.floor(r() * 8)}`, drivers: [{ name: pick(NAMES), phone: '0123456789' }], helpers: [{ name: pick(NAMES) }, { name: pick(NAMES) }] }] });
  for (let i = 0; i < 560; i += 1) {
    const start = Math.floor(r() * 760) - 700;
    t.projects!.push({
      id: 1000 + i, code: `PRJ-${2400 + i}`, name: `${pick(['AKEMI', 'HOUZS'])} Roadshow ${i}`, brand: pick(['AKEMI', 'HOUZS']), company_id: 1, status: i % 10 !== 0 ? 'confirmed' : i % 20 === 0 ? 'cancelled' : 'pending',
      venue: pick(VENUES), venue_address: `Lot ${i}, ${pick(STREETS)}, Kuala Lumpur`, state: r() < 0.3 ? pick(STATES)[0] : null,
      setup_start_at: `${day(start)}T09:00:00`, dismantle_start_at: r() < 0.9 ? `${day(start + 10)}T21:00:00` : null,
      setup_crew: crewJson(), dismantle_crew: crewJson(), delivery_remark: r() < 0.3 ? 'Loading bay B, after 10pm' : null,
      setup_driver_user_id: 100 + (i % 12), setup_helper_1_id: 101, setup_helper_2_id: null, dismantle_driver_user_id: 100 + (i % 12),
      dismantle_helper_1_id: 102, dismantle_helper_2_id: null, setup_lorry_id: 200 + (i % 8), dismantle_lorry_id: 200 + (i % 8), archived_at: null,
    });
  }
  for (let i = 0; i < 110; i += 1) {
    const so = t.mfg_sales_orders![1432 + (i * 7) % 1152]!;
    const date = day(Math.floor(r() * 60) - 20);
    t.assr_cases!.push({
      id: 5000 + i, assr_no: `ASSR/2611-${String(i).padStart(3, '0')}`, company_id: 1, doc_no: so.doc_no, status: 'Open',
      stage: pick(['pending_delivery_service', 'pending_supplier_pickup', 'inspection']), customer_name: pick(NAMES), phone: '0123456789', location: 'KL',
      customer_pickup_at: r() < 0.5 ? date : null, inspection_visit_at: null, inspection_by: null, do_date: r() < 0.6 ? date : null,
      delivery_by: pick(['own', null]), pickup_by: pick(['customer', null]), pickup_pic: 'Logistic', sched_delivery_date: r() < 0.3 ? date : null,
      delivery_remark: r() < 0.3 ? 'Replace damaged armrest' : null, addr1: '12, Jalan SS 2/24', addr2: 'Taman Desa', addr3: '47300 Petaling Jaya',
      addr4: so.customer_state, ref_no: `HC${20000 + i}`, delivery_order: null, closed_at: null, archived_at: null,
    });
    if (r() < 0.5) t.assr_case_address!.push({ assr_id: 5000 + i, postcode: '47300', city: 'Petaling Jaya', state: so.customer_state });
    if (i % 3 === 0) t.autocount_delivery_orders!.push({ doc_no: `AC-DO-${i}`, ref: `HC${20000 + i}`, cancelled: 0 });
    if (i % 8 === 0) {
      t.assr_case_legs!.push({
        id: 7000 + i, assr_id: 5000 + i, leg_type: pick(['delivery', 'customer_pickup', 'inspection']), seq: 2, requested_date: day(Math.floor(r() * 30) - 10),
        sched_date: null, actual_date: null, cancelled_at: null, time_range: '9am-12pm', remark: null, amend_reason: null, message_status: null, archived_at: null,
      });
    }
  }
  for (let i = 0; i < 120; i += 1) {
    t.dp_orders!.push({
      id: 9000 + i, company_id: 1, dp_no: `DP-${9000 + i}`, job_type: pick(['SETUP', 'TRANSFER', 'COLLECT']), party_name: pick(NAMES), contact_phone: '012',
      address1: pick(STREETS), address2: null, address3: null, address4: null, city: 'KL', postcode: '50000', state: pick(STATES)[0],
      requested_date: day(Math.floor(r() * 120) - 90), status: pick(['PENDING', 'DELIVERED']), trip_id: null, so_doc_no: null, assr_case_id: null, do_id: null,
      delivery_message_status: null,
    });
  }
  return t;
}

/** The tables the board reads through env.DB (projects, service cases, the AutoCount DO mirror). */
export const WORLD_DB_TABLES: Record<string, string> = {
  projects: 'public.projects', project_venues: 'public.project_venues', users: 'public.users', lorries: 'public.lorries',
  assr_cases: 'public.assr_cases', assr_case_address: 'public.assr_case_address', assr_case_legs: 'public.assr_case_legs',
  autocount_delivery_orders: 'public.autocount_delivery_orders',
};

export const WORLD_DB_DDL = `
  DROP TABLE IF EXISTS scm.lorries, ${Object.values(WORLD_DB_TABLES).join(', ')} CASCADE;
  CREATE TABLE public.projects (
    id bigint PRIMARY KEY, code text, name text, brand text, company_id bigint, status text, venue text, venue_address text, state text,
    setup_start_at text, dismantle_start_at text, setup_crew text, dismantle_crew text, delivery_remark text,
    setup_driver_user_id bigint, setup_helper_1_id bigint, setup_helper_2_id bigint, dismantle_driver_user_id bigint,
    dismantle_helper_1_id bigint, dismantle_helper_2_id bigint, setup_lorry_id bigint, dismantle_lorry_id bigint, archived_at text
  );
  CREATE TABLE public.project_venues (id bigint PRIMARY KEY, company_id bigint, name text, active boolean, postcode text, city text, state text);
  CREATE TABLE public.users (id bigint PRIMARY KEY, name text);
  CREATE TABLE public.lorries (id bigint PRIMARY KEY, plate text);
  CREATE TABLE public.assr_cases (
    id bigint PRIMARY KEY, assr_no text, company_id bigint, doc_no text, status text, stage text, sub_status text, customer_name text, phone text,
    location text, customer_pickup_at text, inspection_visit_at text, inspection_by text, do_date text, delivery_by text,
    pickup_by text, pickup_pic text, actual_pickup_at text, actual_inspection_at text, actual_delivery_at text,
    pickup_cancelled_at text, inspection_cancelled_at text, delivery_cancelled_at text, sched_pickup_date text,
    sched_inspection_date text, sched_delivery_date text, pickup_time_range text, inspection_time_range text,
    delivery_time_range text, pickup_remark text, inspection_remark text, delivery_remark text, pickup_amend_reason text,
    inspection_amend_reason text, delivery_amend_reason text, closed_at text, archived_at text, delivery_message_status text,
    pickup_message_status text, inspection_message_status text, addr1 text, addr2 text, addr3 text, addr4 text, ref_no text,
    delivery_order text
  );
  CREATE TABLE public.assr_case_address (assr_id bigint PRIMARY KEY, postcode text, city text, state text);
  CREATE TABLE public.assr_case_legs (
    id bigint PRIMARY KEY, assr_id bigint, leg_type text, seq integer, requested_date text, sched_date text, actual_date text,
    cancelled_at text, time_range text, remark text, amend_reason text, message_status text, archived_at text
  );
  CREATE TABLE public.autocount_delivery_orders (doc_no text, ref text, cancelled integer);
`;

/** One INSERT per table: the world is ~20,000 rows. */
export async function insertWorld(sql: Sql, target: Record<string, string>, tables: Record<string, Row[]>): Promise<void> {
  for (const [name, rows] of Object.entries(tables)) {
    const t = target[name];
    if (!t || rows.length === 0) continue;
    await sql.unsafe(`INSERT INTO ${t} SELECT * FROM json_populate_recordset(NULL::${t}, $1::text::json)`, [JSON.stringify(rows)]);
  }
}
