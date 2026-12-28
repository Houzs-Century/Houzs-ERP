// Dispatchable SO stock-allocation recompute (document-evidence round,
// 2026-08-01 — the trace check's `ready-no-open-lots` class: 19 lines whose
// stock_status says READY while their (company, warehouse, code) bucket holds
// ZERO open lots. Stale flags: the allocator only ever runs as a post-ship /
// post-GRN side effect, so nothing ever re-evaluated them after their stock
// left. There was NO dispatchable way to run it — recompute-2990-so-allocation
// needs SUPABASE_URL + SERVICE_ROLE_KEY, which the Actions environment does
// not carry (proven by the 2026-08-01 W5 live failure).
//
// REUSE, NOT REPLICATION. This runs the REAL recomputeSoStockAllocation
// (src/scm/lib/so-stock-allocation.ts) — the same function every GRN / DO /
// return triggers — over lib/pgrest-shim.mjs on DATABASE_URL alone. Stale
// READY with no stock flips back to PENDING by the allocator's OWN rules; this
// script contains NO allocation logic. Both companies: the function is global
// by design (older orders claim shared stock first).
//
// The real function has no dry-run mode, so this wraps it in ONE transaction:
//   DRY-RUN (default): BEGIN -> snapshot -> run canonical -> snapshot ->
//     ROLLBACK. Prints per-SO-line stock_status/qty old -> new, the SO header
//     flips, and the ready-no-open-lots lens before/after — the exact APPLY
//     effect, with nothing persisted.
//   APPLY=1: the same flow, COMMIT.
// Per-statement SAVEPOINTs inside the transaction restore PostgREST's
// autocommit semantics for the function's best-effort writes (an audit insert
// that fails must not poison the transaction — the round-2 id-restamp lesson,
// but with MANUAL savepoints on a plain connection, not sql.begin's
// uncaughtError bookkeeping, which is what bit twice).
//
// Env: DATABASE_URL (the only credential). APPLY=1 to commit. DOC=<doc_no>
//      optional single-SO scope (passed to the function's scopeToDocNo).
//      TRACE_ITEM=<item code> optional: log every allocation decision for it.
// Run under tsx (TS imports): npx tsx scripts/recompute-so-allocation.mjs
import "./lib/public-log-guard.mjs";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { SO_TERMINAL_STATES } from "./lib/so-terminal-states.mjs";

const APPLY = process.env.APPLY === "1";
const DOC = (process.env.DOC || "").trim() || undefined;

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
// PostgREST hands a date column over as "YYYY-MM-DD" text; postgres.js would
// make it a Date, which the canonical function then calls .trim() on.
const pg = postgres(DATABASE_URL, {
  ssl: "require", prepare: false, max: 1,
  types: { dateAsText: { to: 1082, from: [1082], serialize: (x) => x, parse: (x) => x } },
});

// The allocator's own live-SO lens (so-stock-allocation.ts step 1), IMPORTED:
// the snapshot must cover exactly the rows the function can touch, and "must"
// is only true if the two read the same constant.
const EXCLUDED = SO_TERMINAL_STATES;

async function snapshotLines() {
  const rows = await pg`
    SELECT i.id::text AS id, i.doc_no, so.company_id, i.item_code,
           i.stock_status, i.stock_qty_ready, so.status::text AS so_status
      FROM scm.mfg_sales_order_items i
      JOIN scm.mfg_sales_orders so ON so.doc_no = i.doc_no
     WHERE i.cancelled = false
       AND UPPER(so.status::text) <> ALL(${EXCLUDED})
       ${DOC ? pg`AND i.doc_no = ${DOC}` : pg``}
     ORDER BY i.doc_no, i.id`;
  return new Map(rows.map((r) => [r.id, r]));
}

async function snapshotHeaders() {
  const rows = await pg`
    SELECT doc_no, status::text AS status FROM scm.mfg_sales_orders
     WHERE UPPER(status::text) <> ALL(${EXCLUDED})
       ${DOC ? pg`AND doc_no = ${DOC}` : pg``}`;
  return new Map(rows.map((r) => [r.doc_no, r.status]));
}

// The trace check's ready-no-open-lots lens, verbatim shape: READY lines whose
// bucket holds no open lots. Printed before AND after, so the run proves the
// stale flags flipped (or says exactly which did not, and why to look).
async function readyNoOpenLots() {
  return pg`
    SELECT i.id::text AS id, i.doc_no, so.company_id, i.item_code, i.stock_status
      FROM scm.mfg_sales_order_items i
      JOIN scm.mfg_sales_orders so ON so.doc_no = i.doc_no
     WHERE i.cancelled = false
       AND UPPER(so.status::text) <> ALL(${EXCLUDED})
       AND i.stock_status = 'READY'
       ${DOC ? pg`AND i.doc_no = ${DOC}` : pg``}
       AND NOT EXISTS (
         SELECT 1 FROM scm.inventory_lots l
          WHERE l.company_id = so.company_id
            AND l.item_code = i.item_code
            AND l.qty_remaining > 0
            AND (i.warehouse_id IS NULL OR l.warehouse_id = i.warehouse_id))
     ORDER BY i.doc_no, i.item_code`;
}

async function main() {
  notice("=== RECOMPUTE SO STOCK ALLOCATION — the canonical function, dispatchable (DATABASE_URL only) ===");
  notice(`mode: ${APPLY ? "APPLY (one transaction, COMMITTED)" : "DRY-RUN (the canonical function runs inside a transaction and is ROLLED BACK — nothing persisted)"}`);
  notice(`scope: ${DOC ? `single SO ${DOC}` : "GLOBAL (both companies — the allocator is global by design; older orders claim shared stock first)"}`);
  notice("");

  const staleBefore = await readyNoOpenLots();
  notice(`ready-no-open-lots lens BEFORE (the stale-READY class the trace check found): ${staleBefore.length} line(s)`);
  for (const r of staleBefore) notice(`  ${r.doc_no} (co=${r.company_id}) ${r.item_code} — READY with zero open lots in its bucket`);
  notice("");

  const { recomputeSoStockAllocation, setAllocationTrace } = await import("../src/scm/lib/so-stock-allocation.ts");
  setAllocationTrace((process.env.TRACE_ITEM || "").trim() || null);
  const { pgrestShim } = await import("./lib/pgrest-shim.mjs");

  // Per-statement savepoints restore PostgREST's autocommit semantics inside
  // the wrapping transaction: the allocator's best-effort writes (audit rows)
  // may fail without poisoning everything after them. Manual savepoints on the
  // plain connection — NOT sql.begin, whose uncaughtError bookkeeping rethrows
  // recovered errors at commit (BUG-HISTORY 2026-08-01, twice).
  /* SERIALIZED (2026-08-29, docs/bugs/0562). The canonical function fans its
     reads out six-wide (paginate-all's CHUNK_CONCURRENCY), and Postgres
     releases a savepoint TOGETHER WITH every savepoint created after it — so
     interleaved triads (SAVEPOINT 5, SAVEPOINT 6, RELEASE 5...) destroyed
     pgrest_sp_6 before its own RELEASE and the sweep died with "savepoint does
     not exist". One statement's triad at a time; the semantics per statement
     are unchanged, and a diagnostic driver has no business being concurrent
     on a single transaction anyway. */
  let spN = 0;
  let spChain = Promise.resolve();
  const spSql = {
    unsafe: (text, params) => {
      const run = async () => {
        spN += 1;
        const sp = `pgrest_sp_${spN}`;
        await pg.unsafe(`SAVEPOINT ${sp}`);
        try {
          const rows = await pg.unsafe(text, params);
          await pg.unsafe(`RELEASE SAVEPOINT ${sp}`);
          return rows;
        } catch (e) {
          await pg.unsafe(`ROLLBACK TO SAVEPOINT ${sp}`);
          throw e;
        }
      };
      const next = spChain.then(run, run);
      spChain = next.then(() => undefined, () => undefined);
      return next;
    },
  };
  const sb = pgrestShim(spSql, "scm");

  let result;
  let before, after, headersBefore, headersAfter, staleAfter;
  await pg.unsafe("BEGIN");
  try {
    before = await snapshotLines();
    headersBefore = await snapshotHeaders();
    result = await recomputeSoStockAllocation(sb, DOC);
    after = await snapshotLines();
    headersAfter = await snapshotHeaders();
    staleAfter = await readyNoOpenLots();
    if (APPLY && result?.ok !== false) {
      await pg.unsafe("COMMIT");
    } else {
      await pg.unsafe("ROLLBACK");
    }
  } catch (e) {
    try { await pg.unsafe("ROLLBACK"); } catch { /* connection-level failure */ }
    throw e;
  }

  notice(`canonical result: ok=${result?.ok} linesFlipped=${result?.linesFlipped} ordersAdvanced=${result?.ordersAdvanced} ordersRegressed=${result?.ordersRegressed}${result?.reason ? ` reason=${result.reason}` : ""}${result?.deferredDocNos ? ` deferred=[${result.deferredDocNos.join(", ")}]` : ""}`);
  /* REFUSED IS NOT "NOTHING TO DO" — docs/bugs/0599, one layer lower.
     This used to warn and then carry on into the diff sections, which print
     "(no line changed — the projection already matches the allocator's own
     answer; idempotent re-run lands here)" and close with "the canonical
     function ran". Both sentences are FALSE after a refusal: the function
     aborted at its first read, so nothing was compared to anything. It was not
     hypothetical — three green production dispatches on 2026-09-07 (runs
     34099835565, 34127825188, 34132871751) each printed exactly that over
     `ok=false … pgrest-shim: unsafe identifier "so.status"`, which is the
     allocator's embedded DO-line read the shim cannot execute.
     A verdict computed over nothing must never read as a pass, so stop here
     and exit non-zero — the same refusal shape resync-so-delivered-status uses. */
  if (result?.ok === false) {
    warn(`the canonical function refused (${result?.reason ?? "no reason"}) — ${APPLY ? "transaction ROLLED BACK, nothing committed" : "dry-run rolled back as always"}.`);
    console.error("REFUSED: the allocator did not run, so NOTHING below would be a comparison —");
    console.error(`  ${result?.reason ?? "no reason given"}`);
    console.error("  Not one line was judged. Do not read this run as 'nothing needed changing'.");
    if (sb.__gaps.length > 0) for (const g of sb.__gaps) console.error(`  ${g}`);
    await pg.end({ timeout: 5 });
    process.exit(3);
  }
  notice("");
  notice("================ PER-LINE stock_status old -> new ================");
  let flips = 0;
  for (const [id, b] of before) {
    const a = after.get(id);
    if (!a) continue;
    if (a.stock_status !== b.stock_status || Number(a.stock_qty_ready ?? 0) !== Number(b.stock_qty_ready ?? 0)) {
      flips += 1;
      notice(`  ${b.doc_no} (co=${b.company_id}) ${b.item_code}: ${b.stock_status}(${b.stock_qty_ready ?? 0}) -> ${a.stock_status}(${a.stock_qty_ready ?? 0})`);
    }
  }
  if (flips === 0) notice("  (no line changed — the projection already matches the allocator's own answer; idempotent re-run lands here)");
  notice("");

  /* ── APPLY ONLY: did the COMMIT actually land? ─────────────────────────────
     EVERYTHING PRINTED ABOVE WAS READ INSIDE THE TRANSACTION. `after` is taken
     between the recompute and the COMMIT, so the per-line list and `flips`
     describe what this transaction INTENDED, not what the database now holds.
     Nothing re-read afterwards, which means a commit that did not stick was
     structurally invisible — the run would print a full, detailed, confident
     report of work that is not there.

     That is not hypothetical. On 2026-09-11 an APPLY dispatch printed
     `linesFlipped=710` and a 710-row per-line list; re-reading those same rows
     from a separate connection found **8** of them changed. The 702 were
     recovered by the Worker-cron path instead. WHY the commit did not stick is
     still UNKNOWN — but this is why nobody could see that it had not.

     So: re-open a SEPARATE connection (the repo's release-discipline rule 3 —
     a fresh one, because the reporting connection is exactly the one that
     cannot tell you this) and compare the rows the report claims it changed
     against what the database says now. Exit non-zero when they disagree: a
     verdict computed over nothing must never read as a pass. */
  if (APPLY && flips > 0) {
    const claimed = [];
    for (const [id, b] of before) {
      const a = after.get(id);
      if (!a) continue;
      if (a.stock_status !== b.stock_status || Number(a.stock_qty_ready ?? 0) !== Number(b.stock_qty_ready ?? 0)) {
        claimed.push({ id, doc_no: b.doc_no, item_code: b.item_code, status: a.stock_status, qty: Number(a.stock_qty_ready ?? 0) });
      }
    }
    const verify = postgres(DATABASE_URL, { ssl: "require", prepare: false, max: 1 });
    let landed = 0;
    const missed = [];
    try {
      const ids = claimed.map((r) => r.id);
      const live = await verify`
        SELECT id::text AS id, stock_status, coalesce(stock_qty_ready, 0)::int AS qty
          FROM scm.mfg_sales_order_items WHERE id::text = ANY(${ids})`;
      const liveById = new Map(live.map((r) => [r.id, r]));
      for (const c of claimed) {
        const got = liveById.get(c.id);
        if (got && got.stock_status === c.status && Number(got.qty) === c.qty) landed += 1;
        else missed.push(`${c.doc_no} ${c.item_code}: claimed ${c.status}(${c.qty}), database says ${got ? `${got.stock_status}(${got.qty})` : "row not found"}`);
      }
    } finally {
      await verify.end({ timeout: 5 });
    }
    notice(`================ COMMIT VERIFICATION (fresh connection) ================`);
    notice(`claimed ${claimed.length} changed line(s); ${landed} read back as claimed, ${missed.length} did not`);
    if (missed.length > 0) {
      for (const m of missed.slice(0, 25)) console.error(`::error::${m}`);
      if (missed.length > 25) console.error(`::error::… and ${missed.length - 25} more`);
      console.error("");
      console.error("THE REPORT ABOVE IS NOT WHAT THE DATABASE HOLDS. The transaction reported success and its");
      console.error("changes are not all there. Do NOT treat this run as a completed recompute; the production");
      console.error("path that does land is the enqueue workflow (the Worker cron drains it).");
      await pg.end({ timeout: 5 });
      process.exit(4);
    }
    notice("every claimed change reads back from a separate connection — the commit landed.");
    notice("");
  }

  notice("================ SO HEADER flips ================");
  let hFlips = 0;
  for (const [doc, b] of headersBefore) {
    const a = headersAfter.get(doc);
    if (a != null && a !== b) {
      hFlips += 1;
      notice(`  ${doc}: ${b} -> ${a}`);
    }
  }
  if (hFlips === 0) notice("  (no header changed)");
  notice("");
  notice(`ready-no-open-lots lens AFTER: ${staleAfter.length} line(s)${staleAfter.length ? " — still stale, listed:" : " — the stale flags flipped."}`);
  for (const r of staleAfter) notice(`  ${r.doc_no} (co=${r.company_id}) ${r.item_code} — investigate: the allocator's own rules kept it READY`);
  notice("");

  if (sb.__gaps.length > 0) {
    console.error("SHIM GAP during the recompute — the canonical function called a method the shim does not implement; aborting non-zero so a silent skip can never read as success:");
    for (const g of sb.__gaps) console.error(`  ${g}`);
    process.exit(1);
  }
  /* A REFUSAL IS NOT AN ANSWER, AND IT MUST NOT EXIT 0. The __gaps guard above
     only catches the shim's OWN `gap()` path; a throw from anywhere else inside
     the canonical function — `pgrest-shim: unsafe identifier "so.status"` is the
     live one — leaves the gap list empty, so the run printed "(no line changed
     — the projection already matches the allocator's own answer)" over a
     function that never executed, and exited green. Run 34127825188 read exactly
     that way on 2026-09-07 while ok=false. The two lines below are the whole
     difference between "nothing to do" and "we did not look". */
  if (result?.ok === false) {
    console.error(`RECOMPUTE REFUSED: ${result?.reason ?? "no reason given"}`);
    console.error("Nothing above describes what a recompute would change — the canonical function did not run. Do NOT read the per-line section as evidence.");
    process.exit(1);
  }
  notice(APPLY
    ? (result?.ok === false ? "NOT COMMITTED — the canonical function refused; see its reason above." : "APPLIED — committed. Re-run in DRY-RUN (expect zero flips) and re-run the SO source-trace check: ready-no-open-lots must shrink to zero.")
    : "DRY-RUN — the canonical function ran and every write above was rolled back. Review, then APPLY=1.");
  notice("=== END ===");
}

main()
  .then(() => pg.end({ timeout: 5 }))
  .catch(async (e) => {
    console.error("RECOMPUTE_SO_ALLOCATION_FAIL", e?.message ?? e);
    try { await pg.end({ timeout: 5 }); } catch { /* already gone */ }
    process.exit(1);
  });
