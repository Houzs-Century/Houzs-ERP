#!/usr/bin/env node
/* The demo company, the app-store review login and a few invented records.
   Runbook: docs/modules/store-review-lock.md. NOT to be run before the lock is
   deployed and both Worker settings are set.

   STEP=setup (default)  company DEMO, the empty role "Store Review", the user
                         (status invited, no password, position Outsource
                         Transporter, company DEMO only), then one warehouse,
                         one Sales Order, one Delivery Order crewed to that
                         user and one trip with one stop, one service case and one
                         calendar event. Every value is invented; no phone, no
                         email, no lorry.
   STEP=retire-driver    after the password is set: the Fleet driver row the
                         account was given goes inactive, so it leaves the real
                         pickers. The driver's own job list does not read
                         `active`. A later change to that user's name, phone,
                         IC, position or status switches it on again.

   MODE=plan (default) does the whole step inside a transaction and rolls it
   back, so a column or constraint the live schema refuses shows up without
   anything being kept (sequence numbers it draws are not given back).
   MODE=apply needs CONFIRM="CREATE THE STORE REVIEW DEMO", commits, then reads
   the result back on a second connection and checks what it says.

   Needs DATABASE_URL, STORE_REVIEW_EMAIL and STORE_REVIEW_COMPANY_CODE, the
   last equal to the value set on the Worker (DEMO): the script cannot read the
   Worker, and a different code there lets demo documents leave the ERP.
   The address is never printed: the
   log of a workflow in this repository is public.

   RE-RUN: safe. Every row is looked up first and left as it is when present.
   It stops without writing when the address belongs to an account that is not
   the one this script makes (another role, or any company besides DEMO). */
import postgres from 'postgres';

const DSN = process.env.DATABASE_URL;
const EMAIL = String(process.env.STORE_REVIEW_EMAIL ?? '').trim().toLowerCase();
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const STEP = (process.env.STEP || 'setup').toLowerCase();
const CONFIRM_PHRASE = 'CREATE THE STORE REVIEW DEMO';
const CODE = 'DEMO';
const ROLE = 'Store Review';
const POSITION = 'outsource transporter';

if (!DSN || !EMAIL.includes('@')) { console.error('need DATABASE_URL and STORE_REVIEW_EMAIL'); process.exit(2); }
if (String(process.env.STORE_REVIEW_COMPANY_CODE ?? '').trim().toUpperCase() !== CODE) {
  console.error(`need STORE_REVIEW_COMPANY_CODE=${CODE}, the same value the Worker setting holds`);
  process.exit(2);
}
if (!['setup', 'retire-driver'].includes(STEP)) { console.error('STEP must be setup or retire-driver'); process.exit(2); }
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const say = (m) => console.log(m);
const ROLLBACK = Symbol('plan only');

/** The account's row with the facts that decide whether it is ours. */
async function account(db) {
  const rows = await db`
    SELECT u.id, u.status, u.password_hash IS NOT NULL AS has_password, r.name AS role, r.permissions,
           lower(p.name) AS position, u.department_id, u.email_alias,
           (SELECT coalesce(string_agg(c.code, ',' ORDER BY c.code), '') FROM public.user_companies uc
              JOIN public.companies c ON c.id = uc.company_id WHERE uc.user_id = u.id) AS companies
      FROM public.users u
      LEFT JOIN public.roles r ON r.id = u.role_id
      LEFT JOIN public.positions p ON p.id = u.position_id
     WHERE lower(u.email) = ${EMAIL}`;
  if (rows.length > 1) throw new Error('more than one account holds that address');
  return rows[0] ?? null;
}

const isOurs = (a) => a.role === ROLE && a.companies === CODE;

async function setup(tx) {
  let [company] = await tx`SELECT id FROM public.companies WHERE upper(code) = ${CODE}`;
  if (!company) {
    [company] = await tx`INSERT INTO public.companies (code, name, is_active) VALUES (${CODE}, 'Demo Company', 1) RETURNING id`;
    say('company DEMO created');
  }
  const co = company.id;

  let [role] = await tx`SELECT id, permissions FROM public.roles WHERE name = ${ROLE}`;
  if (!role) {
    [role] = await tx`INSERT INTO public.roles (name, description, permissions)
      VALUES (${ROLE}, 'App store review login. No permissions.', '[]') RETURNING id, permissions`;
    say('role created');
  }
  if (role.permissions !== '[]') throw new Error('the Store Review role has permissions; it must have none');

  const [position] = await tx`SELECT id FROM public.positions WHERE lower(name) = ${POSITION}`;
  if (!position) throw new Error('there is no Outsource Transporter position');

  let user = await account(tx);
  if (user && !isOurs(user)) throw new Error('that address already has an account this script did not make; nothing changed');
  if (!user) {
    const [made] = await tx`
      INSERT INTO public.users (email, name, role_id, position_id, status, invited_at)
      VALUES (${EMAIL}, 'Store Reviewer', ${role.id}, ${position.id}, 'invited',
              to_char(timezone('UTC', now()), 'YYYY-MM-DD HH24:MI:SS'))
      RETURNING id`;
    await tx`DELETE FROM public.user_companies WHERE user_id = ${made.id}`;
    await tx`INSERT INTO public.user_companies (user_id, company_id) VALUES (${made.id}, ${co})`;
    user = await account(tx);
    say('login created (invited, no password)');
  }

  const [driver] = await tx`SELECT id FROM scm.drivers WHERE user_id = ${user.id}`;
  if (!driver) throw new Error('the staff-account sync made no Fleet driver row for the login');

  let [warehouse] = await tx`SELECT id FROM scm.warehouses WHERE company_id = ${co} AND code = 'DEMO-WH'`;
  if (!warehouse) {
    [warehouse] = await tx`INSERT INTO scm.warehouses (company_id, code, name, is_active)
      VALUES (${co}, 'DEMO-WH', 'Demo Warehouse', true) RETURNING id`;
  }

  const today = tx`(now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date`;
  const customer = 'Demo Customer';
  const address = '1 Example Street';

  const [so] = await tx`SELECT doc_no FROM scm.mfg_sales_orders WHERE doc_no = 'DEMO-SO-1'`;
  if (!so) {
    await tx`INSERT INTO scm.mfg_sales_orders
      (company_id, doc_no, so_date, debtor_name, status, address1, city, currency, line_count, customer_delivery_date)
      VALUES (${co}, 'DEMO-SO-1', ${today}, ${customer}, 'CONFIRMED', ${address}, 'Demo Town', 'MYR', 1, ${today})`;
    await tx`INSERT INTO scm.mfg_sales_order_items (company_id, doc_no, line_no, item_code, item_group, description, qty)
      VALUES (${co}, 'DEMO-SO-1', 0, 'DEMO-ITEM-1', 'accessory', 'Demo Cushion', 1)`;
    say('Sales Order DEMO-SO-1 created');
  }

  // Open to everybody who can read the company's orders, so the reviewer sees it.
  await tx`UPDATE scm.mfg_sales_orders SET open_to_all = true
    WHERE doc_no = 'DEMO-SO-1' AND company_id = ${co} AND open_to_all IS NOT TRUE`;

  // The reviewer sees only cases it opened, so the login is the case's creator.
  let [serviceCase] = await tx`SELECT company_id FROM public.assr_cases WHERE assr_no = 'DEMO-ASSR-1'`;
  if (!serviceCase) {
    [serviceCase] = await tx`INSERT INTO public.assr_cases
      (company_id, assr_no, doc_no, status, stage, priority, complained_date, customer_name, complaint_issue, created_by)
      VALUES (${co}, 'DEMO-ASSR-1', 'DEMO-SO-1', 'Open', 'pending_review', 'normal', ${today}::text, ${customer},
              'Demo: a cushion seam has come loose', ${user.id})
      RETURNING company_id`;
    say('service case DEMO-ASSR-1 created');
  }
  if (Number(serviceCase.company_id) !== Number(co)) throw new Error('DEMO-ASSR-1 exists in another company');

  // A year long, so the calendar is not empty at a later review.
  let [event] = await tx`SELECT company_id FROM public.projects WHERE code = 'DEMO-EVENT-1'`;
  if (!event) {
    [event] = await tx`INSERT INTO public.projects (company_id, code, name, stage, start_date, end_date, venue, created_by)
      VALUES (${co}, 'DEMO-EVENT-1', 'Demo Furniture Fair', 'setup', ${today}::text, (${today} + 365)::text,
              'Demo Hall', ${user.id})
      RETURNING company_id`;
    say('calendar event DEMO-EVENT-1 created');
  }
  if (Number(event.company_id) !== Number(co)) throw new Error('DEMO-EVENT-1 exists in another company');

  let [order] = await tx`SELECT id, company_id FROM scm.delivery_orders WHERE do_number = 'DEMO-DO-1'`;
  if (!order) {
    [order] = await tx`INSERT INTO scm.delivery_orders
      (company_id, do_number, so_doc_no, debtor_name, do_date, status, address1, city, currency, warehouse_id,
       expected_delivery_at, customer_delivery_date)
      VALUES (${co}, 'DEMO-DO-1', 'DEMO-SO-1', ${customer}, ${today}, 'LOADED', ${address}, 'Demo Town', 'MYR',
              ${warehouse.id}, ${today}, ${today})
      RETURNING id, company_id`;
    await tx`INSERT INTO scm.delivery_order_items (company_id, delivery_order_id, line_no, item_code, item_group, description, qty, uom)
      VALUES (${co}, ${order.id}, 0, 'DEMO-ITEM-1', 'accessory', 'Demo Cushion', 1, 'UNIT')`;
    await tx`INSERT INTO scm.delivery_order_crew (company_id, do_id, driver_1_id, driver_1_name)
      VALUES (${co}, ${order.id}, ${driver.id}, 'Store Reviewer')`;
    say('Delivery Order DEMO-DO-1 created');
  }
  if (Number(order.company_id) !== Number(co)) throw new Error('DEMO-DO-1 exists in another company');

  let [trip] = await tx`SELECT id FROM scm.trips WHERE trip_no = 'DEMO-TRIP-1'`;
  if (!trip) {
    [trip] = await tx`INSERT INTO scm.trips (company_id, trip_no, trip_date, driver_id, warehouse_id, status)
      VALUES (${co}, 'DEMO-TRIP-1', ${today}, ${driver.id}, ${warehouse.id}, 'IN_PROGRESS') RETURNING id`;
    await tx`INSERT INTO scm.trip_stops (company_id, trip_id, stop_no, stop_type, do_id, customer_name, address)
      VALUES (${co}, ${trip.id}, 1, 'DELIVERY', ${order.id}, ${customer}, ${address})`;
    say('trip DEMO-TRIP-1 created');
  }
}

async function retireDriver(tx) {
  const user = await account(tx);
  if (!user || !isOurs(user)) throw new Error('the review login is not there, or is not the one this script makes');
  if (!user.has_password) throw new Error('set the password first: accepting the invite switches the driver row on again');
  const rows = await tx`UPDATE scm.drivers SET active = false WHERE user_id = ${user.id} AND active RETURNING id`;
  say(`driver rows switched off: ${rows.length}`);
}

/** What the database says now, on a connection that wrote nothing. */
async function verify(db) {
  const a = await account(db);
  const wrong = [];
  if (!a) return ['the login is not there'];
  if (a.role !== ROLE || a.permissions !== '[]') wrong.push('role is not the empty Store Review role');
  if (a.companies !== CODE) wrong.push('companies are not DEMO only');
  if (a.position !== POSITION) wrong.push('position is not Outsource Transporter');
  if (a.department_id !== null || a.email_alias) wrong.push('it has a department or a company mailbox address');
  const [rows] = await db`
    SELECT (SELECT bool_and(active) FROM scm.drivers WHERE user_id = ${a.id}) AS driver_active,
           (SELECT count(*)::int FROM scm.delivery_orders o
              JOIN scm.delivery_order_crew k ON k.do_id = o.id
              JOIN scm.drivers d ON d.id = k.driver_1_id
              JOIN public.companies c ON c.id = o.company_id
             WHERE d.user_id = ${a.id} AND c.code = ${CODE} AND o.phone IS NULL AND o.email IS NULL) AS own_orders,
           (SELECT count(*)::int FROM scm.mfg_sales_orders s JOIN public.companies c ON c.id = s.company_id
             WHERE s.doc_no = 'DEMO-SO-1' AND c.code = ${CODE} AND s.open_to_all) AS demo_orders,
           (SELECT count(*)::int FROM public.assr_cases k JOIN public.companies c ON c.id = k.company_id
             WHERE k.assr_no = 'DEMO-ASSR-1' AND c.code = ${CODE} AND k.created_by = ${a.id}) AS demo_cases,
           (SELECT count(*)::int FROM public.projects p JOIN public.companies c ON c.id = p.company_id
             WHERE p.code = 'DEMO-EVENT-1' AND c.code = ${CODE}) AS demo_events`;
  if (rows.driver_active === null) wrong.push('no driver row');
  if (STEP === 'retire-driver' && rows.driver_active !== false) wrong.push('the driver row is still active');
  if (rows.own_orders < 1) wrong.push('no DEMO delivery order without phone or email is crewed to the login');
  if (STEP === 'setup' && (rows.demo_orders < 1 || rows.demo_cases < 1 || rows.demo_events < 1)) {
    wrong.push('the demo Sales Order, service case or calendar event is missing');
  }
  return wrong;
}

async function main() {
  const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  say(`step=${STEP} mode=${APPLY ? 'APPLY' : 'PLAN (rolled back)'}`);
  try {
    await sql.begin(async (tx) => {
      await (STEP === 'setup' ? setup(tx) : retireDriver(tx));
      if (!APPLY) throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
    say('plan finished: everything above was rolled back');
    return;
  } finally {
    await sql.end({ timeout: 5 });
  }

  const fresh = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    const wrong = await verify(fresh);
    if (wrong.length) throw new Error(`committed, but the read-back is wrong: ${wrong.join('; ')}`);
    say('verified on a fresh connection');
  } finally {
    await fresh.end({ timeout: 5 });
  }
}

main().catch((e) => {
  const where = [e.code, e.table_name, e.column_name, e.constraint_name].filter(Boolean).join(' ');
  console.error(`FAILED ${where} ${String(e.message).toLowerCase().split(EMAIL).join('<address>')}`);
  process.exit(1);
});
