// Realign company-1 sofa Sales-Order lines whose demand variant-key has drifted
// from the stock they were received against — the PRE-DELIVERY sibling of
// apply-do-leg-default-stock.mjs (docs/bugs/0722 class). DRY-RUN by default;
// APPLY needs both APPLY=1 and CONFIRM.
//
// WHAT WENT WRONG. MRP matches outstanding sofa demand to on-hand stock by EXACT
// (warehouse_id, item_code, variant_key); company 1 is deliberately on
// exact-match (#5617 kept "company 1 unchanged"). Two cosmetic drifts make a
// sofa that is ALREADY received and sitting in the warehouse read SHORT on the
// MRP — which steers purchasing into buying it a second time:
//   1. INVENTED "Default" leg — SoLineCard's heal seeds a blank sofa Leg Height
//      with "Default" (owner 2026-07-13), so computeVariantKey emits
//      `legheight=default`, which the lot never carries. e.g. HC-SO-011660.
//   2. STRAY inch-mark seat — a line stored `28"` where the model's real option
//      is `28` and the lot is `seatheight=28`. e.g. HC-SO-009708.
//
// WHAT IT DOES. For each not-yet-delivered company-1 sofa line whose demand key
// differs from the variant_key of an OPEN lot received under the line's OWN PO
// (so_item_id -> PO -> batch_no) but is EQUAL once the cosmetic drifts are
// normalised away, it rewrites ONLY that line's `variants` so computeVariantKey
// equals the lot's key exactly (strip the invented leg; align a seat height to
// the lot's value). It touches NO price or cost column — a corrected seat that
// now matches a priced option changes no money that was already quoted. The lot
// is the order's own received goods, so aligning the paperwork to the goods it
// will be fulfilled by is the alignment apply-do-leg-default-stock.mjs makes,
// not a guess.
//
// WHAT IT REFUSES. Anything whose keys are NOT cosmetically equal (28 vs 30,
// "Default" vs "No Leg", a 27" the stock does not share), a line whose own PO
// holds more than one open lot key (ambiguous — a finding, not a repair), and
// any repair whose recomputed key does not land exactly on the lot. A plausible
// guess here is worse than a visible gap. The verdict logic is pure and unit
// tested: scripts/lib/sofa-variant-drift.mjs, tests/sofaVariantDrift.test.mjs.
//
// SAFETY. Every value bound, never interpolated. Each line is written under an
// optimistic guard (variants unchanged since the read) so a concurrent edit
// cannot be clobbered. Verified on a FRESH connection afterwards by recomputing
// the key — the session that wrote is the worst witness that the write landed.
//
// RUN (under tsx, for the TS import of computeVariantKey):
//   DRY-RUN (default):  npx tsx scripts/apply-so-sofa-variant-drift.mjs
//   APPLY: APPLY=1 CONFIRM="ALIGN SOFA ORDER SPEC TO ITS OWN STOCK" \
//          npx tsx scripts/apply-so-sofa-variant-drift.mjs
//
// RE-RUN: convergent/inert. A repaired line's demand key now equals its lot, so
//   the next run's scan reads AGREE for it and writes nothing. It can never
//   re-edit a line, because the drift it keys on is already gone; a second APPLY
//   with nothing in scope writes nothing.
import "./lib/public-log-guard.mjs";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { classifyDrift, repairVariants } from "./lib/sofa-variant-drift.mjs";
import { computeVariantKey } from "../src/scm/shared/variant-key.ts";

const CONFIRM_PHRASE = "ALIGN SOFA ORDER SPEC TO ITS OWN STOCK";
const WANTS_APPLY = process.env.APPLY === "1";
const APPLY = WANTS_APPLY;

const notice = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const warn = (m) => console.log(process.env.GITHUB_ACTIONS ? `::warning::${m}` : m);

function fromDevVars(field) {
  try {
    return readFileSync(".dev.vars", "utf8").match(new RegExp(`^${field}="?([^"\\n]+)"?`, "m"))?.[1];
  } catch {
    return undefined;
  }
}
const DATABASE_URL = process.env.DATABASE_URL || fromDevVars("DATABASE_URL");
if (!DATABASE_URL) {
  console.error("DATABASE_URL not set (env var or .dev.vars). Aborting.");
  process.exit(1);
}
// The refusal lives AT the comparison (release-discipline scans for exactly
// this): CONFIRM must equal the spelled-out phrase before any write, and the
// exit is adjacent so a reader — and the static check — can see it guards.
if (WANTS_APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`APPLY=1 requires CONFIRM="${CONFIRM_PHRASE}" — refusing, nothing was read or written.`);
  process.exit(2);
}

/** Company-1, not-delivered, non-cancelled sofa lines that HAVE an open lot
 *  received under their own PO — the only lines this tool can align, because the
 *  lot is the line's own received stock. */
async function readCandidates(pg) {
  const lines = await pg`
    SELECT soi.id::text AS id, soi.doc_no, soi.item_code, soi.item_group,
           soi.variants, soi.warehouse_id::text AS warehouse_id
      FROM scm.mfg_sales_order_items soi
      JOIN scm.mfg_sales_orders so ON so.doc_no = soi.doc_no AND so.company_id = 1
     WHERE soi.company_id = 1
       AND soi.item_group = 'sofa'
       AND soi.cancelled = false
       AND so.linked_do_doc_no IS NULL
       AND EXISTS (
         SELECT 1
           FROM scm.purchase_order_items pi
           JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id AND po.cancelled_at IS NULL
           JOIN scm.v_inventory_lots_open l ON l.batch_no = po.po_number
                AND l.item_code = soi.item_code AND l.warehouse_id = soi.warehouse_id
                AND l.company_id = 1 AND l.qty_remaining > 0
          WHERE pi.so_item_id = soi.id
       )
     ORDER BY soi.doc_no, soi.item_code`;

  const ids = lines.map((r) => r.id);
  const lots = ids.length === 0 ? [] : await pg`
    SELECT pi.so_item_id::text AS so_item_id,
           l.warehouse_id::text AS warehouse_id,
           COALESCE(l.variant_key, '') AS variant_key
      FROM scm.purchase_order_items pi
      JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id AND po.cancelled_at IS NULL
      JOIN scm.v_inventory_lots_open l ON l.batch_no = po.po_number
           AND l.item_code = pi.item_code AND l.company_id = 1 AND l.qty_remaining > 0
     WHERE pi.so_item_id = ANY(${ids})`;

  /* Distinct lot keys per line, constrained to the line's own warehouse. */
  const whById = new Map(lines.map((r) => [r.id, r.warehouse_id]));
  const lotKeysByLine = new Map();
  for (const r of lots) {
    if (r.warehouse_id !== whById.get(r.so_item_id)) continue;
    const set = lotKeysByLine.get(r.so_item_id) ?? new Set();
    set.add(r.variant_key);
    lotKeysByLine.set(r.so_item_id, set);
  }
  return { lines, lotKeysByLine };
}

/** Pure planning over what the reader found — no I/O, so every branch is in the
 *  unit test's reach through classifyDrift/repairVariants. */
function plan({ lines, lotKeysByLine }) {
  const repairs = [];
  const refusals = [];
  for (const line of lines) {
    const base = { id: line.id, docNo: line.doc_no, itemCode: line.item_code };
    const lotKeys = [...(lotKeysByLine.get(line.id) ?? new Set())];
    if (lotKeys.length !== 1) {
      refusals.push({ ...base, reason: "AMBIGUOUS", detail: `${lotKeys.length} distinct open-lot key(s) under the line's own PO` });
      continue;
    }
    const lotKey = lotKeys[0];
    const demandKey = computeVariantKey(line.item_group, line.variants ?? {});
    const verdict = classifyDrift(demandKey, lotKey);
    if (verdict.verdict === "AGREE") continue; // already matches — nothing to do
    if (verdict.verdict === "REFUSE") {
      refusals.push({ ...base, fromKey: demandKey, toKey: lotKey, reason: verdict.reason, detail: "keys are not cosmetically equal" });
      continue;
    }
    const newVariants = repairVariants(line.variants ?? {}, verdict.edits);
    const newKey = computeVariantKey(line.item_group, newVariants);
    if (newKey !== lotKey) {
      refusals.push({ ...base, fromKey: demandKey, toKey: lotKey, reason: "DID_NOT_CONVERGE", detail: `repaired key ${JSON.stringify(newKey)} != lot key` });
      continue;
    }
    repairs.push({ ...base, fromKey: demandKey, toKey: lotKey, oldVariants: line.variants ?? {}, newVariants });
  }
  return { repairs, refusals };
}

async function main() {
  notice(`\nSO SOFA VARIANT DRIFT — ${APPLY ? "APPLY (writes will be COMMITTED)" : "DRY-RUN (nothing is written)"}`);
  const pg = postgres(DATABASE_URL, { ssl: "require", prepare: false, max: 1 });

  const world = await readCandidates(pg);
  const { repairs, refusals } = plan(world);

  notice(`\n${world.lines.length} candidate sofa line(s) with own-PO stock.`);
  notice(`WOULD REALIGN: ${repairs.length} line(s).`);
  for (const r of repairs) {
    notice(`   ${r.docNo}  ${r.itemCode}   ${r.fromKey}  ->  ${r.toKey}`);
  }
  if (refusals.length) {
    warn(`REFUSED / not drift: ${refusals.length}`);
    for (const f of refusals) warn(`   ${f.docNo} ${f.itemCode} [${f.reason}] ${f.detail ?? ""}`);
  }

  if (repairs.length === 0) {
    notice("\nNothing to realign. Done.");
    await pg.end();
    return;
  }
  if (!APPLY) {
    notice(`\nDRY-RUN — nothing was written. To apply:\n  APPLY=1 CONFIRM="${CONFIRM_PHRASE}" npx tsx scripts/apply-so-sofa-variant-drift.mjs`);
    await pg.end();
    return;
  }

  /* ── Write, one line at a time, under an optimistic guard ─────────────────── */
  let done = 0;
  const failures = [];
  for (const r of repairs) {
    try {
      const updated = await pg`
        UPDATE scm.mfg_sales_order_items
           SET variants = ${pg.json(r.newVariants)}
         WHERE id = ${r.id}::uuid
           AND variants = ${pg.json(r.oldVariants)}
        RETURNING id`;
      if (updated.length !== 1) throw new Error("variants changed since the plan was read — skipped");
      notice(`   ${r.docNo} ${r.itemCode}: realigned to ${r.toKey}`);
      done++;
    } catch (e) {
      failures.push({ docNo: r.docNo, itemCode: r.itemCode, error: String(e?.message ?? e) });
    }
  }
  notice(`\nWRITTEN: ${done} of ${repairs.length} line(s); failures ${failures.length}`);
  for (const f of failures) warn(`   FAILED ${f.docNo} ${f.itemCode}: ${f.error}`);
  await pg.end();

  /* ── Verify on a FRESH connection ─────────────────────────────────────────
     Recompute each repaired line's demand key from the VALUES now stored and
     assert it equals the lot key it was aligned to. A count alone would not see
     a variants block that landed in the wrong shape; this reads the block. */
  const v = postgres(DATABASE_URL, { ssl: "require", prepare: false, max: 1 });
  const ids = repairs.map((r) => r.id);
  const rows = await v`
    SELECT id::text AS id, item_group, variants
      FROM scm.mfg_sales_order_items
     WHERE id = ANY(${ids})`;
  await v.end();

  const toKeyById = new Map(repairs.map((r) => [r.id, r.toKey]));
  const stillDrifted = [];
  for (const row of rows) {
    const key = computeVariantKey(row.item_group, row.variants ?? {});
    const want = toKeyById.get(row.id);
    if (key !== want) stillDrifted.push({ id: row.id, got: JSON.stringify(key), want: JSON.stringify(want) });
  }

  notice("\nVERIFY (fresh connection):");
  notice(`   repaired lines re-read: ${rows.length} of ${repairs.length}`);
  notice(`   lines still not matching their lot: ${stillDrifted.length} (want 0)`);
  for (const s of stillDrifted) warn(`   STILL DRIFTED: ${s.id} got ${s.got} want ${s.want}`);

  if (failures.length > 0 || rows.length !== repairs.length || stillDrifted.length > 0) {
    console.error("\nFAILED — see above. A realign only edits the SO line's variants text; re-run after fixing to converge the rest.");
    process.exit(1);
  }
  notice("\nOK — every drifted sofa line now carries its own stock's key.");
  notice("The MRP reads a 15-min snapshot: these lines clear on the next refresh or on Regenerate.");
}

main().catch((e) => { console.error(e); process.exit(1); });
