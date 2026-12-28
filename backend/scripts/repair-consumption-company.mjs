#!/usr/bin/env node
/* Lot draws whose company_id is not their lot's (written before migration
   20261227T1200). Sets company_id and nothing else, on rows whose lot, movement
   and warehouse agree; any other mismatch is counted and left alone. Apply is
   refused while a trigger or rule on the table would run on the update.

   MODE=plan (default) writes nothing. MODE=apply needs
   CONFIRM="I HAVE REVIEWED THE DRY-RUN".

   RE-RUN: inert. A repaired row no longer differs from its lot, so a second apply updates 0 rows. */
import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import { planRepair, applyRepair, verifyRepair } from './lib/consumption-company-repair.mjs';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const connect = () => postgres(DSN, { ssl: 'require', prepare: false, max: 1 });

async function main() {
  const sql = connect();
  let written;
  try {
    note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'}`);
    const plan = await planRepair(sql);
    const groups = new Map();
    for (const r of plan.rows) {
      const k = `company ${r.was} -> ${r.belongs}  ${r.source_doc_type ?? '-'}`;
      groups.set(k, (groups.get(k) ?? 0) + 1);
    }
    for (const [k, n] of [...groups].sort()) note(`  ${k}: ${n}`);
    note(`rows to repair: ${plan.rows.length}; other mismatches left alone: ${plan.leftAlone}`);
    note(`triggers and rules on the table: ${plan.hooks.length}`);
    for (const h of plan.hooks) note(`  ${h.name} (${h.fires ? 'RUNS on this update' : 'does not run on this update'}): ${h.definition}`);
    if (!APPLY) { note(`PLAN ONLY. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`); return; }
    written = await applyRepair(sql);
    note(`updated ${written.ids.length} row(s)`);
  } finally {
    await sql.end({ timeout: 5 });
  }
  const check = connect();
  try {
    const problems = await verifyRepair(check, written);
    for (const p of problems) console.error(`VERIFY FAILED: ${p}`);
    if (problems.length) process.exitCode = 1;
    else note(`VERIFY OK on a fresh connection: ${written.ids.length} row(s) read their lot's company, other columns unchanged.`);
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
