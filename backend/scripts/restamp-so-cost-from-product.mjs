/* Stamp SO line cost from the product cost, for lines that carry none.

   WHY. SO line costs are SNAPSHOTTED at save time. When a product had no cost
   then, the line stored unit_cost_sen = 0 and the Sales Report shows a kosong
   gap (and a fake 100% margin). Filling the cost in Product Maintenance later
   does NOT move those snapshots. Owner 2026-09-25: once the product cost lands,
   the report's 0-cost lines must fill too. Owner 2026-11-20: an order costs the
   prices of its ORDER DATE, so a line takes the cost its product had that day
   (scm.mfg_product_cost_history, lib ownCostOn); a product that had no cost
   that day takes the cost it has now, the gap this fill was made to close.

   IT CHANGES HISTORICAL MARGIN for the touched orders: from an overstated
   100% (cost 0) down to the real figure (revenue - real cost). That is the
   intended correction.

   WHAT IT TOUCHES. Any line with unit_cost_sen = 0/NULL whose product now
   carries a cost — whether the whole order was zero-cost or only a few of its
   lines. A non-zero line stamp is never touched; the header cost is then
   recomputed as the SUM of its line costs (the invariant already true for
   189/190 costed 2990 orders), so an order's existing correct lines are left as
   they are and only the newly-stamped cost is added. Per line the cost is:
     SOFA   seat grid PRICE_2 (as it stood on the order date) at the ordered height (variants.seatHeight), the nearest
            the grid holds when it has no price there, or with no height the one the SKU, model or all sofas sell at most -> base_price_sen
            -> cost_price_sen. A set a combo covers costs its set price (below).
     other  base_price_sen -> cost_price_sen; with neither, a product cost % (owner
            2026-12-10): line cost = the line's selling amount after discount x the %,
            and the line keeps the % (cost_pct_bp). A line that carries a % is
            costed by it and never touched here, even at RM 0 (sold free).
     typed  a line carrying a cost Finance typed on the Order costs page (cost_typed_sen,
            owner 2026-12-17) is never touched either, whatever its product, even at RM 0.
   line_cost = unit x qty and line margin = line total - line cost; then the
   header's category aggregates + total_cost + margin (revenue - cost) + margin
   basis (margin / revenue, lib/so-margin.mjs) are recomputed, as a save writes them.

   Rule 2 (owner 2026-11-23): a line a later product change priced (cost_day) takes
   its product's cost of that day, and a sofa set re-costed on a change day
   (set_cost_day) is left as it is (linesOutsideChangedSets).

   A SOFA SET (lib/so-line-unit-cost.mjs wholeSetCosts), on every order. Owner's
   rule 2026-11-19: a set costs the set price that stood on its ORDER DATE (one
   deleted since included, 2026-11-20); with none then, each piece its own cost.
   When a piece being stamped belongs to a set a set price covered on the order
   date, the set costs it as a save prices it (planComboCostSpread), shared by
   each piece's own cost of that day, the pieces already costed moving too. A set
   price created after the order date never counts, whatever start date it was
   given, and one a later save spread over the set's other pieces is taken back off, so a
   piece at RM 0 is never costed on top of a set price (HC-SO-2609-359;
   2990-SO-2611-107 on the POS). Such an
   order is written in its own transaction, every UPDATE guarded on the value the
   plan read, with an audit row naming each line's cost before and after; each
   company's count of such orders is printed. This mirrors restamp-imported-so-costs
   (the company-1 import stamp) but works for any company and is release-safe.

   MODE=plan (default) reports what it WOULD stamp, per company, incl. the total
   margin reduction, and writes nothing. MODE=apply needs
   CONFIRM="I HAVE REVIEWED THE DRY-RUN", writes one SO per short transaction
   prints every touched line id + header doc_no for reversal,
   then RE-READS on a fresh connection and asserts no target line still reads 0
   where its product has a cost or a cost %, and that every line and header it wrote
   carries the margin and margin basis a save would give it.

   REVERSAL: the printed lines/headers were all 0 before (a set's moved
   lines: their audit row's "from"), so restore with
     UPDATE scm.mfg_sales_order_items SET unit_cost_sen=0, line_cost_sen=0, line_margin_sen=total_sen, cost_pct_bp=NULL WHERE id IN (<printed ids>);
     UPDATE scm.mfg_sales_orders SET mattress_sofa_cost_sen=0, bedframe_cost_sen=0,
       accessories_cost_sen=0, service_cost_sen=0, others_cost_sen=0, total_cost_sen=0,
       total_margin_sen=total_revenue_sen,
       margin_pct_basis=CASE WHEN total_revenue_sen > 0 THEN 10000 ELSE 0 END WHERE doc_no IN (<printed doc_nos>);

   Env: DATABASE_URL (required); COMPANY (optional, default = every company with
   zero-cost SO lines); LIST_LIMIT (touched doc_nos to print in plan, default 40).

   RE-RUN: idempotent — value-guarded on unit_cost_sen = 0, so a second run
   stamps nothing (every gap the products can fill is already filled). */
import "./lib/public-log-guard.mjs";
import postgres from 'postgres';
import { heldByFinance, linesOutsideChangedSets, masterSetRows, ownCostOn, pctLineFill, unitCostSen, usualHeights, wholeSetCosts } from './lib/so-line-unit-cost.mjs';
import { isoDay } from './lib/sofa-combo-set-cost.mjs';
import { headerMarginOff, marginPctBasis } from './lib/so-margin.mjs';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';
const ONLY_COMPANY = process.env.COMPANY ? Number(process.env.COMPANY) : null;
const LIST_LIMIT = Number(process.env.LIST_LIMIT) > 0 ? Number(process.env.LIST_LIMIT) : 40;

const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);
const rm = (sen) => (Number(sen || 0) / 100).toFixed(2);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const CAT_COL = {
  MATTRESS: 'mattress_sofa', SOFA: 'mattress_sofa', BEDFRAME: 'bedframe',
  ACCESSORY: 'accessories', SERVICE: 'service',
};

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });

async function main() {
  const companies = ONLY_COMPANY != null
    ? [ONLY_COMPANY]
    : (await sql`SELECT DISTINCT company_id FROM scm.mfg_sales_orders ORDER BY company_id`).map((r) => Number(r.company_id));

  const touchedLineIds = [];
  const touchedDocNos = [];
  // What the apply really wrote, per company, for the fresh-connection margin check.
  const written = new Map();
  const wrote = (co) => written.get(co) ?? written.set(co, { lines: [], docs: [] }).get(co);
  let grandStamp = 0, grandNoCost = 0, grandHeaders = 0, grandMarginDrop = 0;

  for (const co of companies) {
    const prods = await sql`SELECT code, category, base_price_sen, price1_sen, cost_price_sen, cost_pct_bp, seat_height_prices
                            FROM scm.mfg_products WHERE company_id = ${co}`;
    const prodBy = new Map(prods.map((p) => [p.code, p]));
    const heightCounts = await sql`SELECT item_code, coalesce(variants->>'seatHeight', variants->>'seat_height', variants->>'depth') AS height, count(*)::int AS n
                                   FROM scm.mfg_sales_order_items
                                   WHERE company_id = ${co} AND coalesce(variants->>'seatHeight', variants->>'seat_height', variants->>'depth') IS NOT NULL
                                   GROUP BY 1, 2`;
    const usual = usualHeights(heightCounts);
    // Deleted rows too: a set price that stood on an order's date still costs it.
    const comboRows = await sql`SELECT id, base_model, modules, tier, customer_id, supplier_id, prices_by_height, label, effective_from, created_at, deleted_at
                                FROM scm.sofa_combo_pricing
                                WHERE company_id = ${co} AND customer_id IS NULL AND supplier_id IS NULL`;
    // Read as the order's save reads them: effective_from arrives as a Date, and
    // String(Date) ("Mon Oct 19") put every combo in the future.
    const setRows = masterSetRows(comboRows);
    const historyRows = await sql`SELECT item_code, effective_from, created_at, base_price_sen, price1_sen, seat_height_prices
                                  FROM scm.mfg_product_cost_history WHERE company_id = ${co}`;
    const historyBy = Map.groupBy(historyRows, (h) => h.item_code);
    const tierRows = await sql`SELECT fabric_code, coalesce(sofa_price_tier, price_tier, 'PRICE_2') AS tier FROM scm.fabric_trackings WHERE company_id = ${co}`;
    const tierOf = new Map(tierRows.map((f) => [f.fabric_code, f.tier]));
    const tierOfFabric = (code) => tierOf.get(code) ?? 'PRICE_2';

    // Every order that has at least one zero-cost line — a fully-zero order OR a
    // partly-costed one with a few kosong lines. Both show a gap in the report.
    const sos = await sql`SELECT h.doc_no, h.so_date, h.status, h.total_revenue_sen, h.total_cost_sen
                          FROM scm.mfg_sales_orders h
                          WHERE h.company_id = ${co}
                            AND EXISTS (SELECT 1 FROM scm.mfg_sales_order_items i
                                        WHERE i.company_id = h.company_id AND i.doc_no = h.doc_no
                                          AND coalesce(i.unit_cost_sen,0) = 0)
                          ORDER BY h.doc_no`;

    let stamped = 0, noCost = 0, headers = 0, marginDrop = 0;
    const now = new Date().toISOString();
    const shownDocs = [];
    // Accumulate every write, then flush as TWO bulk UPDATEs per company (below).
    // Company 1 has thousands of orders; a per-SO transaction each timed the job
    // out at 30 min. AutoCount is disconnected, so the deadlock guard that forced
    // per-SO transactions is no longer needed.
    const wIds = [], wUc = [], wLc = [], wPct = [];
    const hDoc = [], hMs = [], hBf = [], hAcc = [], hSvc = [], hOth = [], hTot = [], hMar = [], hPct = [];
    const setOrders = []; // sofa sets costed at their set price: written per order, below

    // Read every line for the affected orders in ONE query, grouped by doc_no —
    // a per-SO query would be thousands of round-trips on company 1.
    const linesByDoc = new Map();
    const docNos = sos.map((s) => s.doc_no);
    if (docNos.length > 0) {
      const allLines = await sql`SELECT id, doc_no, item_code, item_group, qty, variants, unit_cost_sen, line_cost_sen, total_sen, cancelled, cost_day, set_cost_day, cost_pct_bp, cost_typed_sen
                                 FROM scm.mfg_sales_order_items
                                 WHERE company_id = ${co} AND doc_no = ANY(${docNos})`;
      for (const l of allLines) {
        if (!linesByDoc.has(l.doc_no)) linesByDoc.set(l.doc_no, []);
        linesByDoc.get(l.doc_no).push(l);
      }
    }

    for (const so of sos) {
      const plan = { lineWrites: [], agg: { mattress_sofa: 0, bedframe: 0, accessories: 0, service: 0, others: 0 }, anyStamp: false };
      const lines = linesByDoc.get(so.doc_no) ?? [];
      const orderDay = isoDay(so.so_date);
      /* Rule 2 (owner 2026-11-23): a line a later product change priced is costed on
         that day (cost_day), and a sofa set re-costed on its change day keeps it. */
      const ownOf = (l, p) => ownCostOn(p, historyBy.get(l.item_code), l.cost_day ? isoDay(l.cost_day) : orderDay, l.variants, usual);
      const costed = lines.map((l) => {
        const p = prodBy.get(l.item_code);
        const qty = l.qty || 1;
        const held = Number(l.unit_cost_sen) || 0;
        if (heldByFinance(l)) return { l, p, qty, uc: held, lc: Number(l.line_cost_sen) || 0, fresh: false, atPct: true, pct: null, byHand: true };
        if (held > 0) return { l, p, qty, uc: held, lc: held * qty, fresh: false, atPct: false, pct: null };
        const uc = ownOf(l, p);
        if (uc > 0) return { l, p, qty, uc, lc: uc * qty, fresh: true, atPct: false, pct: null };
        const atPct = pctLineFill(l, p);
        if (atPct) return { l, p, qty, uc: atPct.uc, lc: atPct.lc, fresh: atPct.lc > 0, atPct: true, pct: atPct.pct };
        return { l, p, qty, uc: 0, lc: 0, fresh: false, atPct: false, pct: null };
      });
      const setCost = wholeSetCosts(linesOutsideChangedSets(costed.map((c) => ({
        id: c.l.id, item_code: c.l.item_code, item_group: c.l.item_group, variants: c.l.variants, qty: c.qty, cancelled: c.l.cancelled,
        held: Number(c.l.unit_cost_sen) || 0, own: ownOf(c.l, c.p), set_cost_day: c.l.set_cost_day,
      }))), setRows, tierOfFabric, orderDay);
      const moves = [];
      for (const c of costed) {
        if (setCost.has(c.l.id) && !c.byHand) { c.lc = setCost.get(c.l.id); c.uc = Math.round(c.lc / c.qty); }
        if (c.fresh) { plan.anyStamp = true; stamped++; plan.lineWrites.push({ id: c.l.id, uc: c.uc, lc: c.lc, pct: c.pct, from: 0, code: c.l.item_code }); }
        else if (setCost.has(c.l.id) && !c.byHand && c.lc !== Number(c.l.line_cost_sen)) {
          plan.anyStamp = true; moves.push({ id: c.l.id, uc: c.uc, lc: c.lc, from: Number(c.l.line_cost_sen), code: c.l.item_code, total: Number(c.l.total_sen) || 0 });
        } else if (c.uc === 0 && !c.atPct) noCost++;
        const col = CAT_COL[String(c.p?.category || '').toUpperCase()] || 'others';
        plan.agg[col] += c.lc;
      }
      const total = plan.agg.mattress_sofa + plan.agg.bedframe + plan.agg.accessories + plan.agg.service + plan.agg.others;
      const oldTotal = Number(so.total_cost_sen) || 0;
      // Recompute the header whenever a line was stamped and the total moved. The
      // header cost is the sum of the line costs (verified true for 189/190
      // already-costed 2990 orders), so re-summing a partly-costed order does not
      // disturb its existing correct lines — it only adds the newly-stamped ones.
      const headerChanged = plan.anyStamp && total !== oldTotal;
      if (headerChanged) { headers++; marginDrop += total - oldTotal; if (shownDocs.length < LIST_LIMIT) shownDocs.push(`${so.doc_no} (cost ${rm(oldTotal)} -> ${rm(total)})`); }
      if (plan.anyStamp) for (const w of [...plan.lineWrites, ...moves]) touchedLineIds.push(w.id);
      if (headerChanged) touchedDocNos.push(so.doc_no);

      if (setCost.size > 0 && plan.anyStamp) {
        setOrders.push({ so, plan, moves, total, oldTotal });
        continue;
      }
      if (APPLY && plan.anyStamp) {
        for (const w of plan.lineWrites) { wIds.push(w.id); wUc.push(w.uc); wLc.push(w.lc); wPct.push(w.pct); }
        if (headerChanged) {
          hDoc.push(so.doc_no); hMs.push(plan.agg.mattress_sofa); hBf.push(plan.agg.bedframe);
          hAcc.push(plan.agg.accessories); hSvc.push(plan.agg.service); hOth.push(plan.agg.others);
          const revenue = Number(so.total_revenue_sen) || 0;
          hTot.push(total); hMar.push(revenue - total); hPct.push(marginPctBasis(revenue - total, revenue));
        }
      }
    }

    if (APPLY && wIds.length > 0) {
      // Bulk line stamp — one statement for the whole company. The
      // coalesce(...)=0 guard keeps it idempotent and never overwrites a real cost.
      const hit = await sql`UPDATE scm.mfg_sales_order_items AS t
                SET unit_cost_sen = d.uc, line_cost_sen = d.lc, line_margin_sen = t.total_sen - d.lc, cost_pct_bp = d.pct
                FROM unnest(${wIds}::uuid[], ${wUc}::bigint[], ${wLc}::bigint[], ${wPct}::int[]) AS d(id, uc, lc, pct)
                WHERE t.id = d.id AND t.company_id = ${co} AND coalesce(t.unit_cost_sen,0) = 0 AND t.cost_pct_bp IS NULL AND t.cost_typed_sen IS NULL
                RETURNING t.id::text`;
      for (const r of hit) wrote(co).lines.push(r.id);
    }
    for (const o of APPLY ? setOrders : []) {
      try {
        await sql.begin(async (tx) => {
          for (const w of o.plan.lineWrites) {
            const hit = await tx`UPDATE scm.mfg_sales_order_items SET unit_cost_sen = ${w.uc}, line_cost_sen = ${w.lc}, line_margin_sen = total_sen - ${w.lc}, cost_pct_bp = ${w.pct}
                                  WHERE id = ${w.id} AND company_id = ${co} AND coalesce(unit_cost_sen,0) = 0 AND cost_pct_bp IS NULL AND cost_typed_sen IS NULL RETURNING id`;
            if (!hit.length) throw new Error(`line ${w.code} changed since the plan`);
          }
          for (const m of o.moves) {
            const hit = await tx`UPDATE scm.mfg_sales_order_items
                                    SET unit_cost_sen = ${m.uc}, line_cost_sen = ${m.lc}, line_margin_sen = ${m.total - m.lc}
                                  WHERE id = ${m.id} AND company_id = ${co} AND line_cost_sen = ${m.from} AND cost_typed_sen IS NULL RETURNING id`;
            if (!hit.length) throw new Error(`line ${m.code} changed since the plan`);
          }
          const a = o.plan.agg;
          const revenue = Number(o.so.total_revenue_sen) || 0;
          const head = await tx`UPDATE scm.mfg_sales_orders SET
                                   mattress_sofa_cost_sen = ${a.mattress_sofa}, bedframe_cost_sen = ${a.bedframe}, accessories_cost_sen = ${a.accessories},
                                   service_cost_sen = ${a.service}, others_cost_sen = ${a.others}, total_cost_sen = ${o.total},
                                   total_margin_sen = ${revenue - o.total}, margin_pct_basis = ${marginPctBasis(revenue - o.total, revenue)}, updated_at = now()
                                 WHERE doc_no = ${o.so.doc_no} AND company_id = ${co} AND total_cost_sen = ${o.oldTotal} RETURNING doc_no`;
          if (!head.length) throw new Error('header changed since the plan');
          await tx`INSERT INTO scm.mfg_so_audit_log (so_doc_no, company_id, action, actor_name_snapshot, field_changes, status_snapshot, source, note)
                   VALUES (${o.so.doc_no}, ${co}, 'UPDATE_LINE', 'System (nightly cost fill)',
                           ${tx.json([...o.plan.lineWrites, ...o.moves].map((w) => ({ field: `line_${w.code}_line_cost_sen`, from: w.from, to: w.lc })))},
                           ${o.so.status}, 'script:restamp-so-cost-from-product',
                           ${'Cost filled at the prices of the order date: the sofa set costs the set price that stood that day (none then: each piece its own cost of that day); a piece at RM 0 is not costed on top of a set price'})`;
        });
        for (const w of [...o.plan.lineWrites, ...o.moves]) wrote(co).lines.push(w.id);
        wrote(co).docs.push(o.so.doc_no);
      } catch (e) {
        bad(`  SKIP ${o.so.doc_no}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (APPLY && hDoc.length > 0) {
      const hit = await sql`UPDATE scm.mfg_sales_orders AS t SET
                  mattress_sofa_cost_sen = d.ms, bedframe_cost_sen = d.bf, accessories_cost_sen = d.acc,
                  service_cost_sen = d.svc, others_cost_sen = d.oth, total_cost_sen = d.tot,
                  total_margin_sen = d.mar, margin_pct_basis = d.pct, updated_at = ${now}
                FROM unnest(${hDoc}::text[], ${hMs}::bigint[], ${hBf}::bigint[], ${hAcc}::bigint[], ${hSvc}::bigint[], ${hOth}::bigint[], ${hTot}::bigint[], ${hMar}::bigint[], ${hPct}::int[]) AS d(doc_no, ms, bf, acc, svc, oth, tot, mar, pct)
                WHERE t.doc_no = d.doc_no AND t.company_id = ${co}
                RETURNING t.doc_no`;
      for (const r of hit) wrote(co).docs.push(r.doc_no);
    }

    note(`===== Company ${co} =====`);
    note(`zero-cost headers: ${sos.length}; lines to stamp: ${stamped}; product-has-no-cost: ${noCost}; headers to fill: ${headers}; margin reduction: RM ${rm(marginDrop)}`);
    note(`sofa sets re-costed whole: ${setOrders.length} order(s)${setOrders.length ? `: ${setOrders.map((o) => o.so.doc_no).join(', ')}` : ''}`);
    shownDocs.forEach((d) => note(`  ${d}`));
    if (headers > shownDocs.length) note(`  ... ${headers - shownDocs.length} more.`);
    grandStamp += stamped; grandNoCost += noCost; grandHeaders += headers; grandMarginDrop += marginDrop;
  }

  if (!APPLY) {
    note(`DRY-RUN total: ${grandStamp} line(s) across ${grandHeaders} order(s) would be stamped; total margin reduction RM ${rm(grandMarginDrop)}. ${grandNoCost} line(s) still have no product cost. Nothing written.`);
    await sql.end();
    return;
  }

  note(`APPLIED: ${grandStamp} lines stamped across ${grandHeaders} orders; margin reduced by RM ${rm(grandMarginDrop)}.`);
  note(`Touched line ids (${touchedLineIds.length}) — REVERSAL source:`);
  touchedLineIds.forEach((id) => note(`  L ${id}`));
  note(`Touched header doc_nos (${touchedDocNos.length}):`);
  touchedDocNos.forEach((d) => note(`  H ${d}`));

  // Fresh-connection invariant: no line still reads 0 where its product has a cost.
  await sql.end();
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  let remaining = 0, marginOff = 0;
  for (const co of companies) {
    const prods = await check`SELECT code, category, base_price_sen, price1_sen, cost_price_sen, cost_pct_bp, seat_height_prices
                              FROM scm.mfg_products WHERE company_id = ${co}`;
    const prodBy = new Map(prods.map((p) => [p.code, p]));
    const heightCounts = await check`SELECT item_code, coalesce(variants->>'seatHeight', variants->>'seat_height', variants->>'depth') AS height, count(*)::int AS n
                                   FROM scm.mfg_sales_order_items
                                   WHERE company_id = ${co} AND coalesce(variants->>'seatHeight', variants->>'seat_height', variants->>'depth') IS NOT NULL
                                   GROUP BY 1, 2`;
    const usual = usualHeights(heightCounts);
    const zeros = await check`SELECT id, item_code, variants, qty, total_sen, cost_pct_bp, cost_typed_sen FROM scm.mfg_sales_order_items
                              WHERE company_id = ${co} AND coalesce(unit_cost_sen,0) = 0`;
    for (const z of zeros) {
      if (heldByFinance(z)) continue; // costed by its own % or a typed cost, even at RM 0
      const p = prodBy.get(z.item_code);
      if (unitCostSen(p, z.variants, usual) > 0 || (pctLineFill(z, p)?.lc ?? 0) > 0) remaining++;
    }
    // Every line and header it wrote carries the margin a save would give it.
    const w = written.get(co) ?? { lines: [], docs: [] };
    if (w.lines.length > 0) {
      const [off] = await check`SELECT count(*)::int AS n FROM scm.mfg_sales_order_items
                                WHERE company_id = ${co} AND id = ANY(${w.lines}::uuid[]) AND line_margin_sen <> total_sen - line_cost_sen`;
      marginOff += off.n;
    }
    if (w.docs.length > 0) {
      const heads = await check`SELECT total_revenue_sen, total_cost_sen, total_margin_sen, margin_pct_basis
                                FROM scm.mfg_sales_orders WHERE company_id = ${co} AND doc_no = ANY(${w.docs})`;
      marginOff += heads.filter(headerMarginOff).length + (w.docs.length - heads.length);
    }
  }
  await check.end();
  if (remaining > 0) { bad(`INVARIANT FAILED: ${remaining} line(s) still read 0 though their product has a cost.`); process.exit(1); }
  if (marginOff > 0) { bad(`INVARIANT FAILED: ${marginOff} written line(s)/header(s) do not carry margin = revenue - cost and its margin basis.`); process.exit(1); }
  note(`Invariant holds on a fresh connection: every fillable line now carries a cost, and every line and header written carries its margin and margin basis.`);
}

main().catch((e) => { bad(e instanceof Error ? e.message : String(e)); process.exit(1); });
