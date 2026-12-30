import { describe, expect, test } from 'vitest';
import consignmentLoaner from '../src/scm/lib/consignment-loaner.ts?raw';
import consignmentNotes from '../src/scm/routes/consignment-notes.ts?raw';
import consignmentReturns from '../src/scm/routes/consignment-returns.ts?raw';
import deliveryOrderRevert from '../src/scm/routes/delivery-order-revert.ts?raw';
import deliveryOrdersMfg from '../src/scm/routes/delivery-orders-mfg.ts?raw';
import deliveryReturns from '../src/scm/routes/delivery-returns.ts?raw';
import grns from '../src/scm/routes/grns.ts?raw';
import grnPostTail from '../src/scm/lib/grn-post-tail.ts?raw';
import inventoryAdjustments from '../src/scm/routes/inventory-adjustments.ts?raw';
import { soRouterSource } from './lib/so-router-source';
import purchaseConsignmentReceives from '../src/scm/routes/purchase-consignment-receives.ts?raw';
import purchaseConsignmentReturns from '../src/scm/routes/purchase-consignment-returns.ts?raw';
import purchaseReturns from '../src/scm/routes/purchase-returns.ts?raw';
import soAmendments from '../src/scm/routes/so-amendments.ts?raw';
import stockTakes from '../src/scm/routes/stock-takes.ts?raw';
import stockTransfers from '../src/scm/routes/stock-transfers.ts?raw';
const mfgSalesOrders = soRouterSource();

/* ══════════════════════════════════════════════════════════════════════════════
   SCOPE LEDGER for the durable allocation queue (defect 1, 2026-07-22).

   HONEST STATEMENT OF WHAT SHIPPED. The durable outbox introduced by this PR
   covered FOUR of the THIRTY-EIGHT places that trigger an SO stock-allocation
   recompute; it is SIX as of 2026-08-20, the two additions being the GRN line
   DELETE and PATCH /:id/cancel. The prose below is kept in the tense it was
   written in because it explains WHY the rest were not converted, and that
   reasoning is unchanged — only the counts move, and the LEDGER further down is
   the authority on those. The other thirty-two still call `recomputeSoStockAllocation`
   inline, best-effort: if the Worker dies, the network drops, or the CPU limit
   is hit between the source write and the recompute, the projection stays stale
   until the next unrelated mutation happens to sweep it. Allocation is
   therefore NOT durable in general, and nothing in this repo should be read as
   claiming it is.

   WHY THE REMAINING 34 WERE NOT CONVERTED HERE. `enqueueStockAllocationRecompute`
   is only a durability guarantee when it commits in the SAME database
   transaction as the source write. Only the four converted call sites run under
   `runScmPgCommand`; the rest are ordinary PostgREST route bodies with no
   transaction to join, so enqueuing there would produce a queue row that can
   commit without its source write (or vice versa) — a WORSE lie than the honest
   best-effort call that is there now. Converting them means first moving each
   route onto the PG command transaction, which is a separate project per
   module. Doing it inside this PR — already the largest concurrency change in
   the batch, with no PostgreSQL CI coverage for the scm path — would not be
   reviewable.

   A THIRD CATEGORY, ADDED 2026-08-10: DEFERRED. The SO header PATCH now calls
   `deferAllocationRecompute`, which runs the same best-effort sweep under
   `ctx.waitUntil` instead of awaiting it, because that one global sweep was 10
   of the 10.6 seconds an operator waited to change a delivery date. Deferred
   sits with INLINE on the durability axis, NOT with DURABLE: the sweep queues
   its own retry row before it starts, but not in the save's transaction, so a
   Worker that dies between the two still loses it. It is tracked separately so this
   ledger cannot report a latency change as a durability change — reading
   "inline: 33" without the deferred column would look like a call site was
   made safe when nothing about its guarantee moved.

   EXTENDED 2026-09-11: the SO LINE add / edit / delete routes were deferred the
   same way, for the same reason — each awaited the ~8s sweep before returning,
   and one "save edited SO" fans out to one line write per changed row, so the
   sweeps stacked and the save took tens of seconds and had to be retried. Four
   call sites moved INLINE -> DEFERRED (add has two branches, sofa and non-sofa);
   guarantee unchanged, latency down.

   THIS TEST IS A RATCHET, NOT A TARGET. It pins the exact inventory. Moving a
   call site between any two columns, or adding one, fails this test, which
   forces the follow-up PR to state which line it changed instead of letting the
   numbers drift quietly. Follow-up work (DURABLE conversion): convert by module,
   highest remaining inline count first (grns 4, then delivery-orders /
   delivery-returns / purchase-returns at 3 each and mfg-sales-orders 3), each
   with its own move to `runScmPgCommand`.
   ══════════════════════════════════════════════════════════════════════════ */

/* THE NEEDLES COUNT THE CALL, NOT ITS ARGUMENT NAME. Until 2026-08-20 two of
   them ended `(sb` / `(c, sb`, so they counted a call site by what the caller
   happened to have named its client. `stock-transfers.ts` renamed `sb` to `db`
   when it moved to scopedDb, and this ledger silently read 2 inline call sites
   as 0 — a durability ratchet reporting that two best-effort recomputes had
   become safe, when nothing about them had moved. That is the failure this file
   exists to prevent, in its own matcher.
   Both were broadened and the counts verified UNCHANGED against an untouched
   origin/main checkout (16/16 green with the new needles, before any conversion
   was applied), so the population they count is identical — only the ways it can
   be silently lost are fewer. */
const INLINE = 'await recomputeSoStockAllocation(';
const DURABLE = 'await scheduleStockAllocationAfterCommand(';
const DEFERRED = 'deferAllocationRecompute(';
/* 2026-11-22 (port of Conts D16): the same deferral reached from code that holds
   only a db client, through lib/after-response; inline outside a request. */
const AFTER_SAVE = 'recomputeAllocationAfterSave(';

const count = (source: string, needle: string) => source.split(needle).length - 1;

/** Every module that triggers an allocation recompute, with its exact split. */
const LEDGER: Array<{
  module: string; source: string; inline: number; durable: number; deferred: number; afterSave: number;
}> = [
  { module: 'lib/consignment-loaner.ts', source: consignmentLoaner, inline: 0, durable: 0, deferred: 0, afterSave: 2 },
  { module: 'routes/consignment-notes.ts', source: consignmentNotes, inline: 0, durable: 0, deferred: 0, afterSave: 1 },
  { module: 'routes/consignment-returns.ts', source: consignmentReturns, inline: 0, durable: 0, deferred: 0, afterSave: 1 },
  { module: 'routes/delivery-orders-mfg.ts', source: deliveryOrdersMfg, inline: 0, durable: 0, deferred: 0, afterSave: 3 },
  { module: 'routes/delivery-returns.ts', source: deliveryReturns, inline: 0, durable: 0, deferred: 0, afterSave: 3 },
  /* grns.ts moved 6 -> 5 inline and 0 -> 1 durable on 2026-08-20: the line
     DELETE now runs inside runScmPgCommand, so its queue row commits with the
     stock reversal.
     Then 5 -> 4 inline and 1 -> 2 durable, same day: PATCH /:id/cancel is the
     second route through, so the reversing stock OUT and the recompute request
     commit together. Four GRN routes remain (header PATCH, line add, line edit,
     and the create paths), with postGrnHandler deliberately last.
     docs/ALLOCATION-DURABILITY-PLAN.md. */
  { module: 'routes/grns.ts', source: grns, inline: 0, durable: 2, deferred: 0, afterSave: 3 },
  /* 2026-11-10: the GRN post's recompute moved, unchanged and still inline, into
     the post's after-commit tail (GRN_POST_MODE, lib/stock-post-tx.ts). */
  { module: 'lib/grn-post-tail.ts', source: grnPostTail, inline: 0, durable: 0, deferred: 0, afterSave: 1 },
  /* inventory-adjustments.ts went 1 -> 2 inline on 2026-10-07 (BUG-66): the
     adjustment became an editable document, and an edit that changes a
     bucket's net moves stock, so it re-walks the allocation like the create. */
  { module: 'routes/inventory-adjustments.ts', source: inventoryAdjustments, inline: 0, durable: 0, deferred: 0, afterSave: 2 },
  /* mfg-sales-orders.ts moved 7 -> 3 inline and 1 -> 5 deferred on 2026-09-11:
     the SO line ADD (sofa + non-sofa branches), EDIT and DELETE routes now defer
     the global sweep under ctx.waitUntil instead of awaiting it. Each had blocked
     the response on the ~8s recompute, and one "save edited SO" fans out to one
     line write per changed row, so a multi-line save stacked several ~8s waits
     and timed out into repeated retries. Same guarantee (best-effort, no queue
     row), lower latency — the header PATCH was already deferred. The 3 inline
     that remain are status / proceed / cancel. docs/ALLOCATION-DURABILITY-PLAN.md. */
  /* 5 -> 6 deferred on 2026-11-10: the SO hold / release (document-hold-routes.ts,
     read into the SO router family) now sweeps, because a held order gets no
     stock. It also writes a queue row first, but outside any transaction, so it
     is a REPAIR REQUEST for the cron and is counted as deferred, not durable. */
  { module: 'routes/mfg-sales-orders.ts', source: mfgSalesOrders, inline: 1, durable: 3, deferred: 6, afterSave: 2 },
  { module: 'routes/purchase-consignment-receives.ts', source: purchaseConsignmentReceives, inline: 0, durable: 1, deferred: 0, afterSave: 2 },
  { module: 'routes/purchase-consignment-returns.ts', source: purchaseConsignmentReturns, inline: 0, durable: 0, deferred: 0, afterSave: 1 },
  { module: 'routes/purchase-returns.ts', source: purchaseReturns, inline: 0, durable: 0, deferred: 0, afterSave: 3 },
  /* 2026-11-22 (port of Conts D16): every best-effort trigger answers the save
     first; the one inline call left is the manual "Re-allocate stock" endpoint,
     which returns the sweep's result. DO revert joins the ledger (it always
     re-walked; it was simply never listed). */
  { module: 'routes/delivery-order-revert.ts', source: deliveryOrderRevert, inline: 0, durable: 0, deferred: 0, afterSave: 1 },
  { module: 'routes/so-amendments.ts', source: soAmendments, inline: 0, durable: 1, deferred: 0, afterSave: 0 },
  { module: 'routes/stock-takes.ts', source: stockTakes, inline: 0, durable: 0, deferred: 0, afterSave: 2 },
  { module: 'routes/stock-transfers.ts', source: stockTransfers, inline: 0, durable: 0, deferred: 0, afterSave: 2 },
];

describe('durable allocation coverage is stated honestly', () => {
  for (const entry of LEDGER) {
    test(`${entry.module}: ${entry.durable} durable / ${entry.inline} inline / ${entry.deferred} deferred / ${entry.afterSave} after save`, () => {
      expect(count(entry.source, INLINE), `${entry.module} inline recompute call count changed`)
        .toBe(entry.inline);
      expect(count(entry.source, DURABLE), `${entry.module} durable enqueue count changed`)
        .toBe(entry.durable);
      expect(count(entry.source, DEFERRED), `${entry.module} deferred recompute count changed`)
        .toBe(entry.deferred);
      expect(count(entry.source, AFTER_SAVE), `${entry.module} after-save recompute count changed`)
        .toBe(entry.afterSave);
    });
  }

  test('the totals match the documented scope: 7 durable of 43 triggers', () => {
    const durable = LEDGER.reduce((sum, entry) => sum + entry.durable, 0);
    const inline = LEDGER.reduce((sum, entry) => sum + entry.inline, 0);
    const deferred = LEDGER.reduce((sum, entry) => sum + entry.deferred, 0);
    const afterSave = LEDGER.reduce((sum, entry) => sum + entry.afterSave, 0);
    expect(durable).toBe(7);
    expect(inline).toBe(1);
    expect(deferred).toBe(6);
    expect(afterSave).toBe(29);
    /* The trigger count is unchanged: deferring the four SO line routes
       (2026-09-11) moved them between columns, it did not remove them. 32 are
       still best-effort (27 inline + 5 deferred). The stock-adjustment edit
       (2026-10-07) added one inline trigger: 33 best-effort, 39 in all. The SO
       hold / release (2026-11-10) added one deferred trigger: 34 and 40.
       2026-11-22: 27 inline moved to after-save, and the DO revert (always a
       trigger, never listed) joined: 1 inline + 6 deferred + 28 after save.
       2026-12-09: the PC Receive from-PCO append (PR #6435) added one durable trigger.
       PR #6553: the PC Receive warehouse change added one after-save trigger. */
    expect(inline + deferred + afterSave).toBe(36);
    expect(durable + inline + deferred + afterSave).toBe(43);
  });

  test('the code says out loud that the other triggers are still best-effort', () => {
    // The claim lives next to the implementation, not only in a PR description.
    expect(mfgSalesOrders).toContain('recomputeSoStockAllocation');
  });
});
