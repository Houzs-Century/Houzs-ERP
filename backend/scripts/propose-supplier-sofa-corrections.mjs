#!/usr/bin/env node
/* propose-supplier-sofa-corrections - turn the SUPPLIER'S listing into entries
 * the existing corrections applier can write. READ-ONLY. SELECTs only, no
 * writes, no DDL, no transaction. It PRINTS a JSON document; a human commits it.
 *
 * ── WHY IT FEEDS THE EXISTING CHANNEL INSTEAD OF WRITING ITS OWN ───────────
 * The owner, 2026-09-10: 「你确保你是根源改动那个数据就行了」 — change the data
 * at its ROOT. For a sofa build the root is not one document: the sales order,
 * the purchase order raised from it and the delivery paperwork all carry the
 * same compartments, and correcting one of them alone is how they drift apart.
 *
 * `apply-sofa-compartment-corrections.mjs` is already that tool. It corrects the
 * SO and the PO together so the pair cannot drift, pairs rows by code and
 * UPDATEs in place so `purchase_order_items.so_item_id` survives, refuses a
 * build whose downstream actually moved stock, holds the money still, and
 * re-reads on a fresh connection. Writing a second writer beside it would mean
 * a second set of guards to keep in step - the duplicated-rule failure this
 * repo has paid for repeatedly.
 *
 * So this script's whole job is to produce its INPUT, and the answer it puts
 * there is the supplier's, not ours:
 *
 *     supplier的肯定对的 基本上你可以跟
 *
 * ── HOW A BUILD IS IDENTIFIED, AND WHY NOT BY TEXT ─────────────────────────
 * `lineKeys` - the AutoCount DtlKey the ERP rows carry - not `desc2Match`. A
 * sofa is ONE line in the book, so its DtlKey names exactly one build even on a
 * document holding two (which is what HELD HC-SO-012025 for a day,
 * docs/bugs/0779). Matching on Desc2 text is what needs an `exclude` list when
 * one sofa's description is a substring of another's.
 *
 * ── THE EXCEPTION THE OWNER NAMED, AND IT REVERSES THE AUTHORITY ───────────
 *     除非我们submit了amendment，然后还没发supplier PO amendment
 *     你只需要看我们有什么PO amendment就知道了
 *
 * The supplier is right about what it BUILT. But where we raised a PO AMENDMENT
 * after their export was cut and have not re-sent it, THEIR copy is the stale
 * one and ours is the newer instruction - correcting toward the file would
 * silently undo a change somebody deliberately made. Same shape as
 * erp-amount-is-newer-than-the-book: decide by which side moved LAST, never by
 * which source is nominally the authority.
 *
 * So every PO's amendment record (scm.po_amendments, mig 0194) is read, and a PO
 * carrying one raised AFTER the supplier document's date is EXCLUDED and
 * reported apart. REQUESTED counts as much as APPROVED: a request that has not
 * been sent is exactly the case he is describing.
 *
 * ── WHAT IT REFUSES TO PROPOSE ─────────────────────────────────────────────
 *   - a supplier reference with no purchase order here. Owner: 「找不到PO 可能
 *     已经送完了的 就不理」 - those are old completed orders the cutover never
 *     took (every unmatched one is below PO-009122). Counted, never proposed.
 *   - a build whose PO rows carry more than one DtlKey, or none. Then the build
 *     is not identified and guessing which rows belong to it is the mistake
 *     0779 records.
 *   - a build that ALREADY reads what the supplier says. Nothing to write.
 *
 * It marks - and does not withhold - a build with RECEIVED stock. Changing an
 * item_code under received stock moves the lot off its product, and the applier
 * refuses it by its own rule; the entry is still emitted so the applier is the
 * one place that decision lives, and this script says how many are in that
 * state so nobody is surprised by the refusals.
 *
 *   DATABASE_URL   required
 *   COMPANY_ID     optional, default 1
 *   OUT            optional path to write the JSON to; default stdout
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { parseSofa, pieceSuffix } from './lib/parse-sofa.mjs';
import { loadCorrections } from './lib/sofa-corrections-source.mjs';
import { detail } from "./lib/public-log-rows.mjs";

const CO = Number(process.env.COMPANY_ID || 1);
const OUT = process.env.OUT || '';
const here = path.dirname(fileURLToPath(import.meta.url));

const log = (s = '') => console.log(`::notice::${s}`);
const gz = (f) => JSON.parse(
  zlib.gunzipSync(fs.readFileSync(path.join(here, 'data', f))).toString('utf8').replace(/^﻿/, ''),
);

const norm = (s) => String(s ?? '').trim().toUpperCase();
/* parse-sofa owns what a piece is, CSL -> CONSOLE included (docs/bugs/0807).
   Proposing from a reader that does not fold it would emit a "correction" that
   renames CONSOLE to CSL - a SKU we deliberately do not mint. */
const suffix = pieceSuffix;
const modelOf = (code) => { const s = norm(code); const i = s.indexOf('-'); return i < 0 ? s : s.slice(0, i); };
const bag = (xs) => xs.slice().sort().join('|');
/* One run written from the other end is the SAME SOFA - reversing moves no hand.
   Owner, on HC-PO-009587: 「一样的东西啊 只是LHF 在第一个item而已」. */
const sameSofa = (a, b) => a.join('+') === b.join('+') || a.slice().reverse().join('+') === b.join('+');

/* One value for the whole build, or none. The supplier writes the leg on every
   piece of a run and they agree; where they do NOT agree, no single number is
   the build's leg and writing either would be inventing one. */
const oneOf = (values) => {
  const seen = [...new Set(values.filter((v) => v !== null && v !== undefined && String(v).trim() !== '').map(String))];
  return seen.length === 1 ? seen[0] : null;
};

const book = gz('supplier-so-detail-2026-09-11.json.gz');

/* Builds an earlier round already answered, indexed by document. A round that
   read the OWNER'S OWN drawing is not overridden on ORDER alone: this file
   carries no line-number column, so its sequence is the export's row order, and
   that caveat is stated in check-supplier-listing-vs-erp.mjs's header. Where the
   MULTISET differs the supplier wins, as instructed. Where only the order
   differs and somebody already read the drawing, the drawing keeps the order and
   the supplier still supplies the variants. */
const priorByDoc = new Map();
{
  const loaded = loadCorrections(path.join(here, 'data'));
  for (const b of loaded.builds) {
    if (String(b.source || '').includes('supplier')) continue;
    for (const d of b.docs || []) {
      if (!Array.isArray(b.pieces) || !b.pieces.length) continue;
      const k = String(d).toUpperCase();
      const list = priorByDoc.get(k) ?? [];
      list.push(b);
      priorByDoc.set(k, list);
    }
  }
}
const sql = postgres(process.env.DATABASE_URL, { ssl: 'require', max: 1, prepare: false });

const entries = [];
const stats = { docs: 0, noPo: 0, noRows: 0, ambiguousKey: 0, already: 0, proposed: 0, received: 0, noSo: 0, amended: 0, soNoKey: 0, orderKeptFromDrawing: 0, priorRefuted: 0 };
const refuted = [];
const orderKept = [];
const amendedList = [];
/* EVERY SKIP IS NAMED. Until 2026-09-14 these buckets printed a COUNT and
   nothing else - "build not identified by one key 5" - so a document that could
   not be corrected was invisible, and it resurfaced later as "another one that
   does not tally". Owner, 2026-09-14: 「那这些都要处理吧 要不然之后又跑出来」.
   A count with no names is a backlog nobody can work, so each bucket now keeps
   the documents and the reason. */
const noRowsList = [];
const keylessBesideList = [];
const ambiguousList = [];
const noSoList = [];
const soNoKeyList = [];

try {
  const docs = book.documents
    .map((d) => ({ ...d, lines: d.lines.filter((l) => norm(l.group) === 'SOFA') }))
    .filter((d) => d.lines.length);
  log(`${docs.length} supplier document(s) carry a sofa. Company ${CO}.`);

  for (const d of docs) {
    stats.docs += 1;
    const ref = d.ourPoRef;
    let po = (await sql`SELECT id, po_number FROM scm.purchase_orders
                         WHERE company_id = ${CO} AND linked_ac_docno = ${ref}`)[0]
      ?? (await sql`SELECT id, po_number FROM scm.purchase_orders
                     WHERE company_id = ${CO} AND po_number = ${ref}`)[0]
      /* ...and our own number with the company prefix dropped, which is how the
         Customer PO column writes it on a new order: `PO-2609-051` is our
         `HC-PO-2609-051`. Only for the OUR-doc shape, never for an AutoCount
         number, so it cannot invent a match for a migrated order we do not hold
         (docs/bugs/0807). */
      ?? (/^PO-\d{4}-\d+$/.test(String(ref || ''))
        ? (await sql`SELECT id, po_number FROM scm.purchase_orders
                      WHERE company_id = ${CO} AND po_number = ${`HC-${ref}`}`)[0]
        : undefined);
    if (!po) { stats.noPo += 1; continue; }

    /* The owner's exception: a PO we amended after their export was cut is
       NEWER than the file. REQUESTED counts, not only APPROVED - an amendment
       that has not gone out is precisely the case. */
    const amend = await sql`
      SELECT amendment_no, status::text AS status,
             to_char(created_at, 'YYYY-MM-DD') AS raised,
             to_char(approved_at, 'YYYY-MM-DD') AS approved
        FROM scm.po_amendments
       WHERE po_id = ${po.id}
         AND status::text <> 'REJECTED'
       ORDER BY created_at DESC`;
    const cut = String(d.supplierDate || '').slice(0, 10);
    const newer = amend.filter((a) => !cut || String(a.raised) > cut || (a.approved && String(a.approved) > cut));
    if (newer.length) {
      stats.amended += 1;
      amendedList.push({ po: po.po_number, supplierDoc: d.supplierDoc, cut,
        amendments: newer.map((a) => `${a.amendment_no} ${a.status} raised ${a.raised}`) });
      continue;
    }

    const rows = await sql`
      SELECT i.id, i.item_code, i.linked_ac_dtlkey::text AS dtlkey,
             coalesce(i.received_qty, 0) AS received, i.so_item_id, i.variants
        FROM scm.purchase_order_items i
       WHERE i.purchase_order_id = ${po.id}
         AND lower(coalesce(i.item_group, '')) = 'sofa'
       ORDER BY i.id`;
    if (!rows.length) { stats.noRows += 1; noRowsList.push({ po: po.po_number, supplierDoc: d.supplierDoc }); continue; }

    const keys = [...new Set(rows.map((r) => r.dtlkey).filter(Boolean))];
    const keyless = rows.filter((r) => !r.dtlkey).length;
    if (keys.length !== 1) {
      stats.ambiguousKey += 1;
      ambiguousList.push({
        po: po.po_number, supplierDoc: d.supplierDoc,
        why: keys.length === 0 ? 'no row carries a book line key' : `${keys.length} different book line keys on one purchase order`,
        ours: rows.map((r) => `${suffix(r.item_code)}${r.dtlkey ? '' : '(no key)'}`).join('+'),
        supplier: d.lines.map((l) => suffix(l.code)).join('+'),
      });
      continue;
    }

    const theirs = d.lines.map((l) => suffix(l.code));
    const mine = rows.map((r) => suffix(r.item_code));
    const sameBag = bag(theirs) === bag(mine);
    const sameSeq = theirs.join('+') === mine.join('+');

    const parsed = d.lines.map((l) => (l.desc2 ? parseSofa(l.desc2, modelOf(l.code)) : null));
    const seat = oneOf(parsed.map((p) => p?.size));
    const leg = oneOf(parsed.map((p) => (p?.leg === null || p?.leg === undefined ? null : p.leg)));

    /* The SALES ORDER the purchase order was raised from, so the pair is
       corrected together and cannot drift. */
    const soIds = rows.map((r) => r.so_item_id).filter(Boolean);
    let soDoc = null;
    let soKeys = [];
    if (soIds.length) {
      const so = await sql`
        SELECT DISTINCT i.doc_no, i.linked_ac_dtlkey::text AS dtlkey
          FROM scm.mfg_sales_order_items i
          JOIN scm.mfg_sales_orders h ON h.doc_no = i.doc_no
         WHERE h.company_id = ${CO} AND i.id = ANY(${soIds})`;
      const uniqDocs = [...new Set(so.map((r) => r.doc_no))];
      if (uniqDocs.length === 1) {
        soDoc = uniqDocs[0];
        /* The SALES ORDER carries its OWN key. It is usually the same value as
           the purchase side's, but "usually" is not a reason to reuse one - a
           key that names the wrong line addresses nothing and the round reports
           as applied while writing nothing (the failure pinned by the
           purchase-side test). */
        soKeys = [...new Set(so.map((r) => r.dtlkey).filter(Boolean))];
      }
    }
    if (!soDoc) { stats.noSo += 1; noSoList.push({ po: po.po_number, supplierDoc: d.supplierDoc }); }

    const received = rows.reduce((a, r) => a + Number(r.received || 0), 0);
    if (received > 0) stats.received += 1;

    /* Nothing to write: the build already reads what the supplier says, and the
       supplier states no seat or leg we are missing. */
    const legMissing = leg !== null && rows.some((r) => !((r.variants ?? {}).legHeight));
    if (sameBag && sameSeq && !legMissing && seat === null) { stats.already += 1; continue; }

    const ourModel = oneOf(rows.map((r) => modelOf(r.item_code)));
    if (!ourModel) {
      stats.ambiguousKey += 1;
      ambiguousList.push({
        po: po.po_number, supplierDoc: d.supplierDoc, why: 'more than one sofa MODEL on one purchase order',
        ours: rows.map((r) => r.item_code).join('+'), supplier: d.lines.map((l) => l.code).join('+'),
      });
      continue;
    }
    /* A row with NO book key sitting beside keyed rows of the same build is
       invisible to a correction addressed by that key - it is never selected, so
       it is never matched. Worse, the correction reads those pieces as MISSING
       and adds them again: on HC-PO-010041 the dedicated 1NA and 1A(RHF) were
       the keyless pair, and apply run 34507126629 inserted a second, unlinked
       copy of each beside them (removed 2026-09-15). */
    if (keyless) {
      stats.keylessBeside = (stats.keylessBeside ?? 0) + 1;
      keylessBesideList.push({ po: po.po_number, keyless,
        rows: rows.filter((r) => !r.dtlkey).map((r) => `${suffix(r.item_code)}${r.so_item_id ? '' : ' (no sales link)'}`).join(', ') });
    }

    /* A document may carry MORE THAN ONE earlier answer, and they need not agree
       with each other - HC-PO-009679 held three. Keeping whichever happened to be
       indexed last is arbitrary: on that document it kept the purchase-side
       round, which is the MIRROR of both the 2026-08 drawing and the supplier.
       So pick a prior the supplier CONFIRMS (same sofa - identical, or the same
       run written from the other end) and ignore the ones it refutes. */
    let target = theirs;
    const priors = [
      ...(priorByDoc.get(String(po.po_number).toUpperCase()) ?? []),
      ...(soDoc ? priorByDoc.get(String(soDoc).toUpperCase()) ?? [] : []),
    ];
    const agreeing = priors.filter((b) => sameSofa(b.pieces.map((x) => norm(x)), theirs));
    if (agreeing.length) {
      const p = agreeing[0].pieces.map((x) => norm(x));
      if (p.join('+') !== theirs.join('+')) {
        target = p;
        stats.orderKeptFromDrawing += 1;
        orderKept.push({ po: po.po_number, so: soDoc, drawing: p.join('+'), supplier: theirs.join('+'),
          source: agreeing[0].source });
      }
    } else if (priors.length) {
      /* Every earlier answer disagrees with the supplier. The supplier wins, and
         the earlier entry has to be superseded BY HAND or the loader holds two
         different builds at one address - which its own test refuses. */
      stats.priorRefuted += 1;
      refuted.push({ po: po.po_number, so: soDoc, supplier: theirs.join('+'),
        priors: priors.map((b) => `${b.pieces.join('+')} (${b.source})`) });
    }

    /* ONE ENTRY PER DOCUMENT. A build addressed by line key names exactly one
       document, because a DtlKey belongs to exactly one - pinned by
       sofa-corrections-source.test.mjs. The purchase order and the sales order
       are therefore two entries carrying the SAME target build and each its own
       key, which is also what keeps the pair from drifting: both are corrected
       or neither is. */
    const common = {
      model: ourModel,
      pieces: target,
      ...(seat === null ? {} : { seat }),
      ...(leg === null ? {} : { leg: String(leg) }),
      confidence: 'certain',
      why: `SUPPLIER LISTING ${d.supplierDoc} (${book._source}). The supplier records the build by `
        + `compartment with every variant; the owner named it the authority on a proceeded order `
        + `(「supplier的肯定对的 基本上你可以跟」). Ours reads ${mine.join('+') || '(none)'}, `
        + `the supplier ${theirs.join('+')}`
        + `${sameBag && sameSeq ? ' (pieces already agree; this entry carries the seat/leg only)' : ''}`
        + `${received > 0 ? `. ${received} unit(s) already received against this purchase order.` : '.'}`,
      source: 'supplier-2026-09-11',
    };
    entries.push({ ...common, docs: [po.po_number], lineKeys: keys });
    if (soDoc && soKeys.length) entries.push({ ...common, docs: [soDoc], lineKeys: soKeys });
    else if (soDoc) { stats.soNoKey += 1; soNoKeyList.push({ po: po.po_number, so: soDoc }); }
    stats.proposed += 1;
  }

  const doc = {
    _note: 'Generated by propose-supplier-sofa-corrections.mjs from the supplier listing the owner '
      + 'gave on 2026-09-10. Applied through apply-sofa-compartment-corrections.mjs, which corrects '
      + 'the sales order and the purchase order together.',
    _authority: 'THE SUPPLIER IS RIGHT. Owner 2026-09-10: 「supplier的肯定对的 基本上你可以跟」.',
    _source: book._source,
    _sourceSha256: book._sha256,
    _generatedFrom: `company ${CO}`,
    entries,
  };

  log('');
  log('SUMMARY');
  log(`   supplier sofa documents            ${stats.docs}`);
  log(`   no purchase order here (IGNORED)   ${stats.noPo}   <- owner: already delivered, do not chase`);
  log(`   WE AMENDED IT AFTER THEIR CUT      ${stats.amended}   <- ours is newer; NOT corrected toward the file`);
  for (const a of amendedList) detail(`      ${String(a.po).padEnd(16)} supplier ${a.supplierDoc} cut ${a.cut}   ${a.amendments.join(' | ')}`);
  log(`   purchase order has no sofa row     ${stats.noRows}`);
  for (const a of noRowsList) detail(`      ${String(a.po).padEnd(16)} supplier ${a.supplierDoc}`);
  log(`   build not identified by one key    ${stats.ambiguousKey}   <- NOT corrected; every one named`);
  for (const a of ambiguousList) {
    detail(`      ${String(a.po).padEnd(16)} supplier ${a.supplierDoc}   ${a.why}`);
    detail(`         ours ${a.ours}   supplier ${a.supplier}`);
  }
  log(`   already correct, nothing to write  ${stats.already}`);
  log(`   PROPOSED                           ${stats.proposed}`);
  log(`      of those, no sales order found  ${stats.noSo}   <- purchase order corrected alone`);
  for (const a of noSoList) detail(`         ${String(a.po).padEnd(16)} supplier ${a.supplierDoc}`);
  log(`      sales order found but KEYLESS   ${stats.soNoKey}   <- PO entry only; a keyless line cannot be addressed`);
  for (const a of soNoKeyList) detail(`         ${String(a.po).padEnd(16)} sales order ${a.so}`);
  log(`   KEYLESS ROWS beside a keyed build  ${stats.keylessBeside ?? 0}   <- a key-addressed correction cannot reach these`);
  for (const a of keylessBesideList) detail(`      ${String(a.po).padEnd(16)} ${a.keyless} row(s): ${a.rows}`);
  log(`   entries emitted (PO + SO apart)    ${entries.length}`);
  log(`   an earlier round the supplier REFUTES ${stats.priorRefuted}   <- supersede that entry by hand`);
  for (const r of refuted) detail(`      ${String(r.po).padEnd(16)} supplier ${r.supplier}   earlier: ${r.priors.join(' | ')}`);
  log(`   ORDER kept from an earlier DRAWING ${stats.orderKeptFromDrawing}   <- same pieces, the export has no line number`);
  for (const o of orderKept) {
    detail(`      ${String(o.po).padEnd(16)} drawing ${o.drawing}   supplier ${o.supplier}   (${o.source})`);
  }
  log(`      of those, stock already received ${stats.received}   <- the applier decides, by its own rule`);

  const json = `${JSON.stringify(doc, null, 1)}\n`;
  if (OUT) { fs.writeFileSync(OUT, json); log(`written to ${OUT} (${json.length} bytes)`); }
  else console.log(json);
} finally {
  await sql.end({ timeout: 5 });
}
