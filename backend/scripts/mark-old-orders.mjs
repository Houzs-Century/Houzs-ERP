#!/usr/bin/env node
// mark-old-orders.mjs — the Department P&L's "Mark as old" on a list of orders at
// once, through the page's own handler (PUT /acc-events/departments/old-orders),
// so each order's History reads exactly as a press on the page would. An order
// marked is out of the Performance P&L: sold before the company's books start and
// keyed in again after (src/scm/lib/old-orders.ts). The order itself, its SO date
// and every other report stay.
//   OLD=true (default)  mark the orders of DOCS;
//   OLD=false           take their marks away, so they count again.
//
// Owner 2026-12-30 (「要，开始做」): Houzs's orders sold before 1 September 2026 and
// keyed in again after, told from the ones sold since by hand — the list he was sent.
//
// MODE=plan (default) reads each order and its mark and says what it would do, month
// by month; nothing is written. MODE=apply with CONFIRM="MARK OLD ORDERS" writes, then
// re-reads each order's mark on a fresh connection and exits 1 if one is not as asked.
// Prints counts and order numbers only (the Actions log is public).
//
// RE-RUN: an order already as asked is left alone, so a second run writes nothing.
// ACTOR is stored and shown (the mark, the order's History): in English.
// Env: DATABASE_URL, DOCS (comma list), OLD, ACTOR, COMPANY_ID (default 1).
import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import { pgrestShim } from './lib/pgrest-shim.mjs';
import { saveOldOrderHandler } from '../src/scm/routes/acc-old-orders.ts';

const PHRASE = 'MARK OLD ORDERS';
const MODE = String(process.env.MODE || 'plan').trim().toLowerCase();
const APPLY = MODE === 'apply';
if (APPLY && (process.env.CONFIRM ?? '').trim() !== PHRASE) {
  console.error(`MODE=apply requires CONFIRM="${PHRASE}" — refusing, nothing was written.`);
  process.exit(2);
}
const CO = Number(process.env.COMPANY_ID || 1);
const DOCS = [...new Set(String(process.env.DOCS ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))];
const WORD = String(process.env.OLD || 'true').trim().toLowerCase();
const OLD = WORD === 'true';
const ACTOR = String(process.env.ACTOR ?? '').trim() || 'Finance (owner 2026-12-30, the old orders keyed in again)';
const AIM = OLD ? 'marked as old' : 'not marked';
const say = (s) => console.log(s);
// A date reaches the handler as the text PostgREST answers on the site, not as a Date.
const DATE_AS_TEXT = { dateText: { to: 1082, from: [1082], serialize: (x) => x, parse: (x) => x } };
const connect = () => postgres(process.env.DATABASE_URL, { max: 1, prepare: false, types: DATE_AS_TEXT });

/** The orders of DOCS that carry the mark. */
const markedOf = async (sql) => new Set((await sql`
  SELECT so_doc_no FROM scm.acc_old_orders WHERE company_id = ${CO} AND so_doc_no IN ${sql(DOCS)}`).map((r) => r.so_doc_no));

async function main() {
  if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set.'); process.exit(2); }
  if (DOCS.length === 0) { console.error('DOCS is required — nothing was written.'); process.exit(2); }
  if (WORD !== 'true' && WORD !== 'false') { console.error('OLD is true or false — nothing was written.'); process.exit(2); }
  const sql = connect();
  try {
    say(`mark-old-orders   company ${CO}   mode ${APPLY ? 'APPLY' : 'PLAN'}   ${DOCS.length} order(s) to be ${AIM}`);
    const orders = await sql`
      SELECT doc_no, to_char(so_date, 'YYYY-MM') AS ym FROM scm.mfg_sales_orders WHERE company_id = ${CO} AND doc_no IN ${sql(DOCS)}`;
    const monthOf = new Map(orders.map((o) => [o.doc_no, o.ym]));
    const marked = await markedOf(sql);
    const missing = DOCS.filter((d) => !monthOf.has(d));
    const todo = DOCS.filter((d) => monthOf.has(d) && marked.has(d) !== OLD);
    say(`   not an order of this company: ${missing.length}${missing.length ? ` (${missing.join(', ')})` : ''}`);
    say(`   already ${AIM}: ${DOCS.length - missing.length - todo.length}`);
    say(`   to change: ${todo.length}`);
    for (const ym of [...new Set(todo.map((d) => monthOf.get(d)))].sort()) {
      const its = todo.filter((d) => monthOf.get(d) === ym);
      say(`      ${ym}: ${its.length} (${its.join(', ')})`);
    }
    if (missing.length > 0 && APPLY) { say('\nNothing written: every order of the list must be one of this company.'); process.exitCode = 1; return; }
    if (!APPLY) { say(`\nNothing written. To write: MODE=apply CONFIRM="${PHRASE}"`); return; }

    const sb = pgrestShim(sql, 'scm');
    const user = { name: ACTOR, permissions_set: new Set(['scm.payment_voucher.post']) };
    let done = 0;
    for (const docNo of todo) {
      const res = await saveOldOrderHandler({
        req: { json: async () => ({ docNo, old: OLD }) },
        get: (k) => ({ companyId: CO, supabase: sb, houzsUser: user })[k],
        json: (body, status = 200) => ({ body, status }),
      });
      if (res.status === 200) { done += 1; continue; }
      say(`   ${docNo}: NOT changed (${res.status} ${res.body?.error ?? ''})`);
    }
    say(`\n   changed ${done} of ${todo.length}`);
    if (sb.__gaps.length > 0) { say(`   the database layer lacks: ${sb.__gaps.join('; ')}`); process.exitCode = 1; }

    const check = connect();
    try {
      const now = await markedOf(check);
      const wrong = DOCS.filter((d) => now.has(d) !== OLD);
      say(`Verified on a fresh connection: ${DOCS.length - wrong.length} of ${DOCS.length} ${AIM}${wrong.length ? ` — NOT: ${wrong.join(', ')}` : ''}`);
      if (wrong.length > 0) process.exitCode = 1;
    } finally { await check.end(); }
  } finally { await sql.end(); }
}
main().catch((e) => { console.error(String(e?.message ?? e).slice(0, 300)); process.exit(1); });
