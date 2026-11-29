#!/usr/bin/env node
/* normalize-fleet-crew-names.mjs — tidy the fleet roster's SHOUTING names.
   Owner 2026-11-29: "让司机名字normalize成正规文本". The driver / helper roster
   (scm.drivers, scm.helpers) mixes all-caps names (ABD KHALID BIN TA ARIF,
   SHOHAG, MD SUKKUR ALI) with normal ones (Edward Thomas, Vel Murugan). This
   rewrites the all-caps ONES to proper case so the Project Setup/Dismantle crew
   pickers and the printed names read consistently.

   WHAT IT TOUCHES: only ACTIVE drivers and helpers whose name is ENTIRELY
   uppercase and carries NO digit. The pure, unit-tested rules in
   scripts/lib/person-name-normalize.mjs leave everything else exactly as it is:
     · a plate-named outsource driver (MCF 3084, W 1591 T) has a digit, so it is
       skipped — those are dispatched BY VEHICLE and must stay in capitals;
     · a name already carrying a lowercase letter ("PG WH Assistant") was cased
       on purpose and is skipped.
   Company-agnostic by design: a name's spelling is not company data, so every
   company's roster is tidied in one pass.

   SAFE: the "driver sees my events" calendar match lowercases BOTH sides
   (services/projects.ts: `userName.toLowerCase()` vs `json.toLowerCase()`), and
   it keys off users.name, not scm.drivers.name — so re-casing the roster moves
   no visibility. Only the display spelling changes.

   MODE=plan (default) lists every from -> to and writes nothing. MODE=apply
   needs CONFIRM="NORMALIZE FLEET CREW NAMES", writes both tables in ONE
   transaction, and verifies on a FRESH connection that every active name now
   reads proper (re-reading the VALUES, not a count).

   RE-RUN: inert. Every write targets the proper-case end state and the rules are
   idempotent, so a second run finds nothing left to change and the same
   verification passes. */
import postgres from "postgres";
import { normalizeName } from "./lib/person-name-normalize.mjs";

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error("need DATABASE_URL"); process.exit(2); }
const APPLY = (process.env.MODE || "plan").toLowerCase() === "apply";
const CONFIRM_PHRASE = "NORMALIZE FLEET CREW NAMES";

const sql = postgres(DSN, { ssl: "require", prepare: false, max: 1 });
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const TABLES = [
  { table: "scm.drivers", label: "drivers" },
  { table: "scm.helpers", label: "helpers" },
];

async function planFor(client, table) {
  const rows = await client.unsafe(
    `SELECT id::text AS id, name FROM ${table} WHERE active = true ORDER BY name`,
  );
  const plan = [];
  for (const r of rows) {
    const { next, changed } = normalizeName(r.name);
    if (changed) plan.push({ id: r.id, from: r.name, to: next });
  }
  return { seen: rows.length, plan };
}

async function main() {
  note(`mode=${APPLY ? "APPLY" : "PLAN (writes nothing)"}`);

  const perTable = [];
  let totalChanges = 0;
  for (const { table, label } of TABLES) {
    const { seen, plan } = await planFor(sql, table);
    perTable.push({ table, label, plan });
    totalChanges += plan.length;
    note(`\n[${label}] active: ${seen} ; to tidy: ${plan.length}`);
    for (const p of plan) note(`  "${p.from}" -> "${p.to}"`);
  }

  if (!totalChanges) { note(`\nAlready proper — nothing to do.`); await sql.end({ timeout: 5 }); return; }

  if (!APPLY) {
    note(`\nPLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    await sql.end({ timeout: 5 });
    return;
  }

  // ── APPLY — both tables in ONE transaction ──────────────────────────────
  note(`\n=== APPLYING: ${totalChanges} name(s) across ${perTable.length} table(s) ===`);
  await sql.begin(async (tx) => {
    for (const { table, plan } of perTable) {
      for (const p of plan) {
        await tx.unsafe(`UPDATE ${table} SET name = $1 WHERE id = $2`, [p.to, p.id]);
      }
    }
  });
  note(`  written.`);

  // ── VERIFY on a FRESH connection, re-reading the VALUES ─────────────────
  await sql.end({ timeout: 5 });
  const check = postgres(DSN, { ssl: "require", prepare: false, max: 1 });
  let failed = 0;
  try {
    note(`\n=== VERIFIED ON A FRESH CONNECTION ===`);
    for (const { table, label } of TABLES) {
      const rows = await check.unsafe(
        `SELECT id::text AS id, name FROM ${table} WHERE active = true`,
      );
      let left = 0;
      for (const r of rows) {
        if (typeof r.name !== "string" || normalizeName(r.name).changed) left++;
      }
      if (left !== 0) { failed++; bad(`  [${label}] ${left} active name(s) still not proper`); }
      else note(`  [${label}] ${rows.length} active name(s) re-read, all proper — OK`);
    }
  } finally {
    await check.end({ timeout: 5 });
  }
  if (failed) process.exit(1);
  note(`\nAll checks passed.`);
}

main().catch(async (e) => {
  bad(e.message);
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
