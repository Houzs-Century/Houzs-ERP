#!/usr/bin/env node
/* A `variants` block that became a jsonb ARRAY. Find them, show them, unwrap
   them — and refuse anything whose original object cannot be recovered.

   THE SHAPE. docs/jsonb-double-encoding-coe.md records what happened three
   times on 2026-08-10: binding a PRE-SERIALIZED STRING to a jsonb parameter.
   The driver hands Postgres a json string, and a `variants || …` merge against
   a string produces an ARRAY instead of the object every reader expects. Every
   consumer then reads `variants->>'fabricCode'` as NULL, so the line has no
   fabric, no seat height and no leg — it is not "wrong", it is absent.

   HOW IT WAS FOUND. Not by a report. Every apply in the fabric family ends
   with arrayShapeCheck, and on 2026-08-13 three separate prod runs each ended
   with the same line: "SO: 7 variants block(s) of ARRAY shape". The count did
   not move between runs, which is what proves those runs did not cause it —
   and every repoint in lib/fabric-write.mjs carries
   `AND jsonb_typeof(i.variants) = 'object'` in its WHERE, so none of them can
   touch an array-shaped row in the first place. Seven rows have been sitting
   like this since August, invisible because nothing had ever counted them.

   THE RECONSTRUCTION, and its limit. THREE damage shapes are recoverable:

     [ {...} ]      the object survived, wrapped in a one-element array.
     [ "{...}" ]    the object survived as a STRING inside a one-element array
                    — the double-encoding proper.
     [ {...}, "{...}" ]
                    element 0 is the object and the tail is the PATCH that was
                    being merged when the bad bind turned the merge into an
                    append. Where the tail only fills slots element 0 leaves
                    null or empty, it is merged in: taking element 0 alone would
                    drop the very measurement the write was for (2026-09-11,
                    docs/bugs/0814). A tail that CONTRADICTS a stated value is
                    still refused.

   Both are unwrapped back to the object. ANYTHING ELSE IS REFUSED and printed
   in full: more than one element, an element that is not an object and does
   not parse as one, an empty array. A variants block decides what gets built
   and what it costs; a plausible guess there is worse than a visible gap.

   MODE=plan (default) prints every row's actual content and writes nothing.
   MODE=apply needs CONFIRM="I HAVE REVIEWED THE DRY-RUN", writes one row at a
   time, and verifies on a fresh connection that no array-shaped block remains
   on any arm.

   RE-RUN: inert. Keyed on jsonb_typeof(variants) = 'array', which the unwrap turns into 'object'. */
import postgres from 'postgres';
import { ARMS, skippedArms } from './lib/fabric-write.mjs';
import { detail } from "./lib/public-log-rows.mjs";

/* arrayShapeCheck asks only about ARRAYS. A jsonb STRING is the other half of
   the same damage — and after the first version of this script wrote seven of
   them, it is a state that exists in prod. Both are "variants is not an
   object", which is the only thing any reader cares about. */
const badShapeCheck = (client, co) => Promise.all(ARMS.map(async (arm) => {
  const r = await client.unsafe(
    `SELECT COUNT(*)::int AS n FROM ${arm.t} i
      WHERE EXISTS (${arm.ex}) AND jsonb_typeof(i.variants) IN ('array', 'string')`, [co]);
  return { arm: arm.name, n: r[0].n };
}));

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const CO = Number(process.env.COMPANY || 1);
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

/** The object this array was before it was mangled, or null when it cannot be
 *  recovered without guessing. */
/** An element as an object, whether it arrived as one or as a json string. */
const asObject = (el) => {
  if (el && typeof el === 'object' && !Array.isArray(el)) return el;
  if (typeof el === 'string') {
    try {
      const parsed = JSON.parse(el);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* not JSON — falls through to null */ }
  }
  return null;
};

function unwrap(arr) {
  /* A jsonb STRING holding an object's JSON. That is what the first version of
     this script wrote into seven prod rows by binding a serialized string to a
     parameter the driver had already typed jsonb — the same double-encoding
     the script exists to undo, one layer further in. Parsing it once returns
     the object it was always meant to be. */
  if (typeof arr === 'string') {
    const inner = asObject(arr);
    if (inner) return { ok: true, obj: inner, how: 'jsonb STRING holding the object — double-encoded, one parse recovers it' };
    return { ok: false, why: 'variants is a jsonb string that does not parse to an object' };
  }
  if (!Array.isArray(arr)) return { ok: false, why: `variants is a ${typeof arr}, not an array or a string` };
  if (!arr.length) return { ok: false, why: 'empty array — nothing survived' };

  const head = asObject(arr[0]);
  if (!head) return { ok: false, why: `element 0 is a ${typeof arr[0]}, not an object` };
  if (arr.length === 1) {
    return { ok: true, obj: head, how: typeof arr[0] === 'string' ? 'json STRING wrapped in an array' : 'object wrapped in an array' };
  }

  /* THE REAL PROD SHAPE, from the 2026-08-13 plan — all seven identical:

       [ {colourId, fabricId, fabricCode, seatHeight, specials, …},
         "{\"seatHeight\":\"35\\\"\"}" ]

     Element 0 is the COMPLETE variants object. Element 1 is the fragment that
     was being merged in when the bad bind turned `variants || <string>` into
     an array instead of a merge — and in every one of the seven, its value was
     ALREADY in element 0 (35" = 35", 32" = 32", 30" = 30", 24" = 24").

     So the tail is redundant, and taking element 0 loses nothing. But that is
     PROVEN here, not assumed: every key of every later element must exist in
     element 0 with an equal value. A tail that adds or contradicts anything is
     refused and the difference is named, because "take the first one" applied
     blindly is how a merge silently drops a seat height. */
  /* A SECOND prod shape, 2026-09-11: the tail is the patch that was being
     merged, and element 0 has NOTHING in that slot —

       [ {gap: null, divanHeight: "8\"", …}, "{\"gap\":\"10\\\"\"}" ]

     Two rows arrived this way when `apply-supplier-bedframe-variants.mjs` bound
     a pre-serialized patch (docs/bugs/0814). Taking element 0 alone would be a
     recovery that silently DROPS the measurement the write was for. Merging an
     empty slot cannot lose anything, so a tail key whose head value is
     null/absent/empty is MERGED; a tail key that contradicts a value element 0
     actually states is still refused, unchanged — that is the case the original
     rule was written for and it stays exactly as strict. */
  const extras = [];
  const merged = { ...head };
  const filled = [];
  for (let i = 1; i < arr.length; i++) {
    const tail = asObject(arr[i]);
    if (!tail) return { ok: false, why: `element ${i} is a ${typeof arr[i]} that is not an object` };
    for (const [k, v] of Object.entries(tail)) {
      const mine = head[k];
      if (JSON.stringify(mine) === JSON.stringify(v)) continue;
      const empty = mine === undefined || mine === null || String(mine).trim() === '';
      if (empty) { merged[k] = v; filled.push(`${k}=${JSON.stringify(v)}`); continue; }
      extras.push(`element ${i} key "${k}": ${JSON.stringify(v)} vs ${JSON.stringify(mine)} in element 0`);
    }
  }
  if (extras.length) return { ok: false, why: `the tail is not redundant — ${extras.join('; ')}` };
  if (filled.length) return { ok: true, obj: merged, how: `${arr.length} elements, tail merged into empty slots (${filled.join(', ')})` };
  return { ok: true, obj: head, how: `${arr.length} elements, tail proven redundant against element 0` };
}

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'} company=${CO}`);

  note(`\n=== MIS-SHAPED variants (array OR string), per arm ===`);
  const before = await badShapeCheck(sql, CO);
  for (const a of before) if (a.n) note(`  ${a.arm}: ${a.n}`);
  const total = before.reduce((s, a) => s + a.n, 0);
  note(`  total: ${total}`);
  for (const s of skippedArms()) note(`  SKIPPED ${s.kind} ${s.table} — ${s.why}`);
  if (!total) { note(`\nNothing to repair.`); await sql.end({ timeout: 5 }); return; }

  /* Read them WITH their identity, so a refused row can be opened by a human
     rather than described. The arm list is the shared one, so a table that
     gained a mangled row later is included without editing this file. */
  /* ASK WHICH COLUMNS EXIST. Not every arm carries item_code —
     inventory_movements does not — and a hard-coded select fails the WHOLE
     run on the first arm that lacks it, which is what happened on the first
     prod plan. The identity column is resolved per arm and degrades to NULL
     rather than taking the script down. */
  const cols = await sql`SELECT table_schema || '.' || table_name AS t, column_name
                           FROM information_schema.columns WHERE table_schema = 'scm'`;
  const has = new Map();
  for (const r of cols) {
    if (!has.has(r.t)) has.set(r.t, new Set());
    has.get(r.t).add(r.column_name);
  }
  const rows = [];
  for (const arm of ARMS) {
    const have = has.get(arm.t) ?? new Set();
    const idCol = ['item_code', 'sku_code', 'item_code'].find((cName) => have.has(cName));
    const r = await sql.unsafe(
      `SELECT i.id::text AS id, ${idCol ? `i.${idCol}` : 'NULL'} AS item_code, i.variants::text AS raw
         FROM ${arm.t} i
        WHERE EXISTS (${arm.ex}) AND jsonb_typeof(i.variants) IN ('array', 'string')`, [CO]);
    for (const x of r) rows.push({ arm: arm.name, t: arm.t, ...x });
  }

  const fix = [], refuse = [];
  for (const r of rows) {
    let parsed;
    try { parsed = JSON.parse(r.raw); } catch { refuse.push({ ...r, why: 'variants is not valid JSON at all' }); continue; }
    const u = unwrap(parsed);
    if (u.ok) fix.push({ ...r, obj: u.obj, how: u.how });
    else refuse.push({ ...r, why: u.why });
  }

  note(`\n=== WHAT IS ACTUALLY IN THEM ===`);
  for (const r of fix) {
    detail(`  ${r.arm} ${r.id} ${String(r.item_code ?? '-').padEnd(22)} RECOVERABLE (${r.how})`);
    detail(`      now:  ${r.raw.slice(0, 220)}`);
    detail(`      then: ${JSON.stringify(r.obj).slice(0, 220)}`);
  }
  for (const r of refuse) {
    bad(`  ${r.arm} ${r.id} ${String(r.item_code ?? '-').padEnd(22)} REFUSED — ${r.why}`);
    detail(`      raw:  ${r.raw.slice(0, 300)}`);
  }
  note(`\n  recoverable: ${fix.length}   refused: ${refuse.length}`);

  if (!APPLY) {
    note(`\nPLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    await sql.end({ timeout: 5 });
    return;
  }

  note(`\n=== REPAIRING ${fix.length} ROW(S) ===`);
  let wrote = 0;
  for (const r of fix) {
    /* $2::text::jsonb, and the ::text is the whole point.
 
       The first version wrote `$2::jsonb` and produced a jsonb STRING — the
       exact damage docs/jsonb-double-encoding-coe.md is about, reproduced by
       the script written to repair it. postgres.js infers the bind type, sends
       the parameter as jsonb, and `::jsonb` on something already typed jsonb
       is a no-op: the serialized text is stored as a jsonb scalar string
       instead of being parsed into an object. Seven prod rows went from
       array-shaped to string-shaped, and the verification caught it because it
       asserts jsonb_typeof and re-reads fabricCode rather than trusting the
       row count.
 
       ::text forces the parameter to arrive as TEXT, so the following ::jsonb
       is a real PARSE. This is why the COE's rule is "never let a serializer
       near a jsonb parameter" — and why a repair must verify the SHAPE it
       produced, not the number of rows it touched. */
    const back = await sql.unsafe(
      `UPDATE ${r.t} SET variants = $2::text::jsonb
        WHERE id = $1 AND jsonb_typeof(variants) IN ('array', 'string')
       RETURNING id::text AS id`, [r.id, JSON.stringify(r.obj)]);
    wrote += back.length;
    detail(`  ${back.length ? 'OK ' : 'SKIP'} ${r.arm} ${r.id} ${r.item_code ?? '-'}`);
  }
  note(`  written: ${wrote} of ${fix.length}`);

  await sql.end({ timeout: 5 });
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    note(`\n=== VERIFIED ON A FRESH CONNECTION ===`);
    const after = await badShapeCheck(check, CO);
    const left = after.reduce((s, a) => s + a.n, 0);
    for (const a of after) if (a.n) bad(`  ${a.arm}: ${a.n} still mis-shaped (array or string)`);
    note(`  mis-shaped blocks remaining: ${left} (was ${total}); ${refuse.length} of those are the refused rows`);
    /* Prove the recovered rows read as objects again — an object that no
       consumer can query is the same as no object. */
    for (const r of fix.slice(0, 10)) {
      const [row] = await check.unsafe(
        `SELECT jsonb_typeof(variants) AS t, variants->>'fabricCode' AS fabric FROM ${r.t} WHERE id = $1`, [r.id]);
      detail(`  ${r.arm} ${r.id}: variants is ${row?.t}, fabricCode reads "${row?.fabric ?? '(none)'}"`);
    }
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch(async (e) => {
  bad(e.message);
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
