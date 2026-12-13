#!/usr/bin/env node
/* Owner decision 2026-12-12: the service-case Issue Category names WHO caused
   the problem, in 14 categories. This script (1) puts the 14 into the
   Service Maintenance list (assr_issue_categories) and retires the old names,
   and (2) moves each past case to the category the owner reviewed in
   scripts/data/assr-issue-category-2026-12.json.

   A case is moved only when its current issue_category still equals the "from"
   value in the file, so a case a person re-categorised after the review is left
   alone and listed as SKIPPED. Category edits are not in the case activity log
   (owner 2026-07-21: config noise); the data file keeps every "from" value, so
   swapping from/to reverses the run.

   MODE=plan (default) prints every planned change and writes nothing.
   MODE=apply needs CONFIRM="RECLASSIFY SERVICE CASES", writes in one
   transaction, then re-reads on a fresh connection and checks every listed
   case now holds its target or was skipped, and the active list is exactly
   the 14.

   RE-RUN: inert. A moved case no longer matches its "from" value, and the list
   upsert is keyed on slug. */
import postgres from 'postgres';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'RECLASSIFY SERVICE CASES';
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(readFileSync(join(here, 'data', 'assr-issue-category-2026-12.json'), 'utf8'));
const CATEGORIES = data.categories;
const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const allowed = new Set(CATEGORIES);
const badRows = data.cases.filter((c) => !allowed.has(c.to) || !Number.isInteger(c.id));
if (CATEGORIES.length !== 14 || badRows.length) {
  bad(`data file invalid: ${CATEGORIES.length} categories, ${badRows.length} case rows with an unknown target`);
  process.exit(1);
}

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });

const current = await sql`SELECT id, assr_no, issue_category FROM assr_cases WHERE id = ANY(${data.cases.map((c) => c.id)})`;
const byId = new Map(current.map((r) => [Number(r.id), r]));
const norm = (v) => (v ?? '').trim();
const moves = [];
const skipped = [];
for (const c of data.cases) {
  const row = byId.get(c.id);
  if (!row) { skipped.push({ ...c, why: 'case not found' }); continue; }
  if (norm(row.issue_category) === c.to) continue;
  if (norm(row.issue_category) !== norm(c.from)) { skipped.push({ ...c, why: `now "${norm(row.issue_category)}"` }); continue; }
  moves.push(c);
}

const [{ t: activeType }] = await sql`SELECT data_type AS t FROM information_schema.columns WHERE table_name = 'assr_issue_categories' AND column_name = 'active' LIMIT 1`;
const ON = activeType === 'boolean' ? true : 1;
const OFF = activeType === 'boolean' ? false : 0;
const list = await sql`SELECT id, slug, name, active::int AS active, sort_order FROM assr_issue_categories ORDER BY sort_order, name`;
const pickOrder = [...list].sort((a, b) => Number(b.active) - Number(a.active) || Number(a.id) - Number(b.id));
const keep = new Set(CATEGORIES.map((n) => pickOrder.find((r) => r.name.toLowerCase() === n.toLowerCase() || r.slug.toLowerCase() === slugOf(n))?.id));
const retire = list.filter((r) => Number(r.active) === 1 && !keep.has(r.id));

note(`cases in file: ${data.cases.length}; to move: ${moves.length}; already there: ${data.cases.length - moves.length - skipped.length}; skipped: ${skipped.length}`);
const tally = new Map();
for (const m of moves) tally.set(`${m.from || '(empty)'} -> ${m.to}`, (tally.get(`${m.from || '(empty)'} -> ${m.to}`) || 0) + 1);
for (const [k, n] of [...tally].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${k}`);
for (const s of skipped) console.log(`SKIP ${s.assr_no} (${s.id}): ${s.why}; planned ${s.to}`);
console.log(`active column: ${activeType}`);
console.log(`list: activate/insert ${CATEGORIES.length}; retire ${retire.length}: ${retire.map((r) => r.name).join(' | ')}`);
for (const m of moves) console.log(`MOVE ${m.assr_no} (${m.id}): ${m.from || '(empty)'} -> ${m.to}`);

if (!APPLY) { note('plan only, nothing written'); await sql.end(); process.exit(0); }

await sql.begin(async (tx) => {
  for (const [i, name] of CATEGORIES.entries()) {
    const slug = slugOf(name);
    const [hit] = await tx`SELECT id FROM assr_issue_categories
                            WHERE LOWER(name) = LOWER(${name}) OR LOWER(slug) = LOWER(${slug})
                            ORDER BY active::int DESC, id LIMIT 1`;
    if (hit) await tx`UPDATE assr_issue_categories SET name = ${name}, sort_order = ${(i + 1) * 10}, active = ${ON} WHERE id = ${hit.id}`;
    else await tx`INSERT INTO assr_issue_categories (slug, name, sort_order, active) VALUES (${slug}, ${name}, ${(i + 1) * 10}, ${ON})`;
  }
  for (const r of retire) await tx`UPDATE assr_issue_categories SET active = ${OFF} WHERE id = ${r.id}`;
  for (const m of moves) {
    await tx`UPDATE assr_cases SET issue_category = ${m.to}
              WHERE id = ${m.id} AND COALESCE(TRIM(issue_category), '') = ${norm(m.from)}`;
  }
});
await sql.end();

const fresh = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const after = await fresh`SELECT id, issue_category FROM assr_cases WHERE id = ANY(${moves.map((m) => m.id)})`;
const afterById = new Map(after.map((r) => [Number(r.id), norm(r.issue_category)]));
const wrong = moves.filter((m) => afterById.get(m.id) !== m.to);
const active = (await fresh`SELECT name FROM assr_issue_categories WHERE active::int = 1`).map((r) => r.name);
await fresh.end();
const listOk = active.length === CATEGORIES.length && CATEGORIES.every((n) => active.includes(n));
if (wrong.length || !listOk) {
  for (const w of wrong) bad(`${w.assr_no} holds "${afterById.get(w.id)}", expected "${w.to}"`);
  if (!listOk) bad(`active list is ${active.length} names, expected the 14: ${active.join(' | ')}`);
  process.exit(1);
}
note(`applied: ${moves.length} cases moved, ${skipped.length} skipped, active list = the 14`);
