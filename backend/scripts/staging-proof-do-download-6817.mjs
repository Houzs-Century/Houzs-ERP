#!/usr/bin/env node
/* Staging proof for PR 6817 (a transporter downloads their own Delivery Order, never another transporter's).
   STEP=seed adds two made-up transporters, each with one lorry, one sign-in and one Delivery Order.
   STEP=clean deletes exactly those rows. MODE=plan (default) runs the same step and rolls it back.
   No mail is sent: the sign-ins are inserted with a password hash (PW_HASH), so no invite exists.
   RE-RUN: seed stops on the fixed ids if the rows are already there; clean finds nothing the second time. */
import postgres from 'postgres';

const STAGING = 'minnapsemfzjmtvnnvdd';
const PROD = 'anogrigyjbduyzclzjgn';
const CONFIRM_PHRASE = 'STAGING MADE UP ROWS';
const DSN = process.env.DATABASE_URL ?? '';
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const STEP = process.env.STEP ?? '';
const PW_HASH = process.env.PW_HASH ?? '';

if (!DSN.includes(STAGING) || DSN.includes(PROD)) {
  console.error('REFUSED: this connection is not the staging project');
  process.exit(2);
}
if (STEP !== 'seed' && STEP !== 'clean') {
  console.error('STEP must be seed or clean');
  process.exit(2);
}
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}
if (STEP === 'seed' && !/^[A-Za-z0-9+/=]{20,}\$[A-Za-z0-9+/=]{40,}$/.test(PW_HASH)) {
  console.error('PW_HASH is not a salt$hash value');
  process.exit(2);
}

const id = (kind, n) => `68170000-0000-4000-8000-0000000${kind}000${n}`;
const SIDES = [1, 2].map((n) => ({
  n, letter: n === 1 ? 'A' : 'B',
  threepl: id('1', n), lorry: id('2', n), delivery: id('3', n), line: id('4', n),
  email: `person${n}@proof6817.invalid`, plate: `PROOF681${n}`, doNo: `DO-PROOF6817-${n}`,
}));
const all = (key) => SIDES.map((s) => s[key]);

const OPTIONS = { ssl: 'require', prepare: false, max: 1, fetch_types: false, connect_timeout: 15 };

const PEOPLE = 'SELECT id FROM scm.threepl_users WHERE email IN ($1, $2)';
const TABLES = [
  ['threepl_events', 'subject IN ($1, $2)', 'email'],
  ['threepl_sessions', `user_id IN (${PEOPLE})`, 'email'],
  ['threepl_links', `user_id IN (${PEOPLE})`, 'email'],
  ['threepl_users', 'email IN ($1, $2)', 'email'],
  ['crew_change_log', 'do_id IN ($1::uuid, $2::uuid)', 'delivery'],
  ['delivery_order_crew', 'do_id IN ($1::uuid, $2::uuid)', 'delivery'],
  ['delivery_order_items', 'delivery_order_id IN ($1::uuid, $2::uuid)', 'delivery'],
  ['delivery_orders', 'id IN ($1::uuid, $2::uuid)', 'delivery'],
  ['lorries', 'id IN ($1::uuid, $2::uuid)', 'lorry'],
  ['threepl_companies', 'id IN ($1::uuid, $2::uuid)', 'threepl'],
];
const countRows = async (q) => {
  const out = {};
  for (const [table, where, key] of TABLES) {
    out[table] = (await q.unsafe(`SELECT count(*)::int AS n FROM scm.${table} WHERE ${where}`, all(key)))[0].n;
  }
  return out;
};

const add = (q, table, row) => {
  const cols = Object.keys(row);
  return q.unsafe(`INSERT INTO scm.${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
};

async function seed(q) {
  const [company] = await q.unsafe(`SELECT id FROM public.companies WHERE code = 'HOUZS'`);
  for (const s of SIDES) {
    await add(q, 'threepl_companies', { id: s.threepl, company_id: company.id, name: `Test Transport ${s.letter}` });
    await add(q, 'lorries', { id: s.lorry, company_id: company.id, plate: s.plate, is_internal: false, threepl_company_id: s.threepl });
    await add(q, 'delivery_orders', {
      id: s.delivery, company_id: company.id, do_number: s.doNo, debtor_name: `Test Customer ${s.letter}`,
      address1: `${s.n} Example Road`, city: 'Example Town', postcode: '00000', phone: '0100000000', status: 'LOADED', do_date: '2026-12-25', created_by: '00000000-0000-4000-8000-000000000001',
    });
    await add(q, 'delivery_order_items', {
      id: s.line, delivery_order_id: s.delivery, company_id: company.id, item_code: `TEST-SOFA-${s.letter}`,
      description: `Test sofa ${s.letter}`, qty: 1, uom: 'PCS', line_no: 1,
    });
    await add(q, 'delivery_order_crew', { do_id: s.delivery, company_id: company.id, lorry_id: s.lorry, lorry_plate: s.plate });
    await add(q, 'threepl_users', {
      company_id: company.id, threepl_company_id: s.threepl, name: `Test Person ${s.letter}`, email: s.email, password_hash: PW_HASH,
    });
  }
}

async function clean(q) {
  for (const [table, where, key] of TABLES) {
    const gone = await q.unsafe(`DELETE FROM scm.${table} WHERE ${where} RETURNING 1`, all(key));
    console.log(`deleted from ${table}: ${gone.length}`);
  }
}

const required = async (q, table) => (await q.unsafe(
  `SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'scm' AND table_name = $1 AND is_nullable = 'NO' AND column_default IS NULL AND is_identity = 'NO'`,
  [table])).map((r) => r.column_name).join(', ');
const triggers = async (q, table) => (await q.unsafe(
  `SELECT tgname FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal`, [`scm.${table}`])).map((r) => r.tgname).join(', ');

const db = postgres(DSN, OPTIONS);
const UNDO = new Error('plan only');
try {
  console.log(`before: ${JSON.stringify(await countRows(db))}`);
  if (!APPLY) {
    for (const [table] of TABLES) console.log(`${table}: required [${await required(db, table)}] triggers [${await triggers(db, table)}]`);
  }
  await db.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL lock_timeout = '5s'`);
    await (STEP === 'seed' ? seed(tx) : clean(tx));
    await tx.unsafe('SET CONSTRAINTS ALL IMMEDIATE');
    console.log(`inside the transaction: ${JSON.stringify(await countRows(tx))}`);
    if (!APPLY) throw UNDO;
  }).catch((e) => { if (e !== UNDO) throw e; console.log('plan only: rolled back'); });
} finally {
  await db.end();
}

const fresh = postgres(DSN, OPTIONS);
try {
  const after = await countRows(fresh);
  console.log(`after, fresh connection: ${JSON.stringify(after)}`);
  if (APPLY && STEP === 'clean') {
    if (Object.values(after).some((n) => n !== 0)) throw new Error('made-up rows are still there');
    console.log('PASS: every made-up row is gone');
  } else if (APPLY) {
    const rows = await fresh.unsafe(
      `SELECT d.id::text AS id, d.do_number, l.threepl_company_id::text AS carrier FROM scm.delivery_orders d
         JOIN scm.delivery_order_crew c ON c.do_id = d.id JOIN scm.lorries l ON l.id = c.lorry_id
        WHERE d.id IN ($1::uuid, $2::uuid) ORDER BY d.do_number`, all('delivery'));
    const shape = SIDES.every((s, i) => rows[i]?.id === s.delivery && rows[i]?.do_number === s.doNo && rows[i]?.carrier === s.threepl);
    if (!shape) throw new Error('a Delivery Order is not on its own transporter');
    console.log('PASS: each Delivery Order is on its own transporter');
  }
} finally {
  await fresh.end();
}
