#!/usr/bin/env node
/* Second pass of the outsource-driver name merge: the PROJECT crew JSON.
 *
 * WHY (owner 2026-12-02). merge-outsource-driver-names.mjs cleaned the delivery
 * records and the trips, but the Last Mile driver filter still showed stray
 * UPPER-CASE spellings (HUA / JAN / SHAKTI / JALIA, and Cheah / Teik Hua) — those
 * come from a project's setup / dismantle / service crew, which is a JSON blob
 * whose driver names are ALSO typed free-hand:
 *   { "lorry_crew":[{"plate":"MCF3084","drivers":[{"name":"JALIA",...}]}],
 *     "drivers":[{"name":"JALIA",...}], ... }
 * The board surfaces drivers[].name, so the same person appears many ways.
 *
 * SCOPE, tight. Only projects whose crew JSON mentions an OUTSOURCE PLATE
 * (MCF 3084 / W 1591 T / PHG 5628), and within them only driver names in the
 * owner-confirmed map are rewritten (lorry_crew[].drivers[].name and the
 * top-level drivers[].name). Helpers, phones, plates and every other field are
 * left exactly as they were; a name not in the map is untouched.
 *
 * MODE=plan (default) prints every name change and writes nothing. MODE=apply
 * needs CONFIRM="I HAVE REVIEWED THE DRY-RUN", writes each column back as
 * ::text::jsonb (a real parse, never a double-encoded string), then verifies on
 * a FRESH connection that no mapped variant remains in any touched project's
 * crew. RE-RUN: inert — a name already canonical is not in the map as a change. */
import postgres from 'postgres';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';

const NAME_MAP = {
  CHEAH: 'Cheah Teik Hua',
  HUA: 'Cheah Teik Hua',
  'TEIK HUA': 'Cheah Teik Hua',
  'CHEAH TEIK HUA': 'Cheah Teik Hua',
  JAN: 'Jan',
  SHAKTI: 'Shakti',
  JALIA: 'Jalia',
  JALIL: 'Jalia', // owner confirmed JALIL is a typo of Jalia (2026-12-02)
  'NG KAR KHENG': 'Ng Kar Kheng',
};
const PLATE_RE = '(MCF3084|W1591T|PHG5628)';
const COLS = ['setup_crew', 'dismantle_crew', 'service_crew'];

const normKey = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
const canonOf = (name) => {
  const c = NAME_MAP[normKey(name)];
  return c && c !== name ? c : null;
};

const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

/** Rewrite driver names in a parsed crew object in place; returns the list of
 *  "from -> to" changes made. Only drivers[].name (top-level and per lorry). */
function normalizeCrew(crew) {
  const changes = [];
  const fixList = (arr) => {
    for (const d of Array.isArray(arr) ? arr : []) {
      if (!d || typeof d !== 'object') continue;
      const to = canonOf(d.name);
      if (to) { changes.push(`"${d.name}" -> "${to}"`); d.name = to; }
    }
  };
  fixList(crew?.drivers);
  for (const lc of Array.isArray(crew?.lorry_crew) ? crew.lorry_crew : []) fixList(lc?.drivers);
  return changes;
}

/** Any mapped variant still present in a parsed crew's driver names? */
function leftoverVariants(crew) {
  const out = [];
  const scan = (arr) => { for (const d of Array.isArray(arr) ? arr : []) if (d && canonOf(d.name)) out.push(d.name); };
  scan(crew?.drivers);
  for (const lc of Array.isArray(crew?.lorry_crew) ? crew.lorry_crew : []) scan(lc?.drivers);
  return out;
}

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'}`);

  const rows = await sql`
    SELECT id,
           setup_crew::text     AS setup_crew,
           dismantle_crew::text AS dismantle_crew,
           service_crew::text   AS service_crew
      FROM public.projects
     WHERE setup_crew::text     ~ ${PLATE_RE}
        OR dismantle_crew::text ~ ${PLATE_RE}
        OR service_crew::text   ~ ${PLATE_RE}`;

  const edits = []; // { id, col, json, changes }
  for (const r of rows) {
    for (const col of COLS) {
      const raw = r[col];
      if (!raw) continue;
      let obj;
      try { obj = JSON.parse(raw); } catch { bad(`project ${r.id} ${col}: not valid JSON — skipped`); continue; }
      const changes = normalizeCrew(obj);
      if (changes.length) edits.push({ id: r.id, col, json: JSON.stringify(obj), changes });
    }
  }

  note(`\n=== project crew name changes (${edits.length} column(s)) ===`);
  const tally = new Map();
  for (const e of edits) {
    note(`  project ${e.id} ${e.col}: ${e.changes.join(', ')}`);
    for (const c of e.changes) tally.set(c, (tally.get(c) ?? 0) + 1);
  }
  note(`  totals:`);
  for (const [k, n] of [...tally].sort()) note(`    ${String(n).padStart(3)}  ${k}`);

  if (!edits.length) { note(`\nNothing to merge.`); await sql.end({ timeout: 5 }); return; }
  if (!APPLY) {
    note(`\nPLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    await sql.end({ timeout: 5 });
    return;
  }

  note(`\n=== WRITING ${edits.length} column(s) ===`);
  let wrote = 0;
  for (const e of edits) {
    const r = e.col === 'setup_crew'
      ? await sql`UPDATE public.projects SET setup_crew = ${e.json}::text::jsonb WHERE id = ${e.id} RETURNING id`
      : e.col === 'dismantle_crew'
        ? await sql`UPDATE public.projects SET dismantle_crew = ${e.json}::text::jsonb WHERE id = ${e.id} RETURNING id`
        : await sql`UPDATE public.projects SET service_crew = ${e.json}::text::jsonb WHERE id = ${e.id} RETURNING id`;
    wrote += r.length;
  }
  note(`  columns written: ${wrote} of ${edits.length}`);

  await sql.end({ timeout: 5 });

  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    note(`\n=== VERIFIED ON A FRESH CONNECTION ===`);
    const ids = [...new Set(edits.map((e) => e.id))];
    const after = await check`
      SELECT id, setup_crew::text AS setup_crew, dismantle_crew::text AS dismantle_crew, service_crew::text AS service_crew
        FROM public.projects WHERE id IN ${check(ids)}`;
    let left = 0;
    for (const r of after) {
      for (const col of COLS) {
        if (!r[col]) continue;
        try {
          const v = leftoverVariants(JSON.parse(r[col]));
          for (const n of v) { bad(`  project ${r.id} ${col}: still "${n}" -> "${canonOf(n)}"`); left++; }
        } catch { /* already reported above */ }
      }
    }
    note(`  mapped variants still in touched projects: ${left} (want 0)`);
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch(async (e) => {
  bad(e.message);
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
