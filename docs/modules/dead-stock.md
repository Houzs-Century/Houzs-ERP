# Dead & Extra Stock and DS numbers

Page `/scm/dead-stock` (Inventory), phone screen `dead-stock`. One DS number per piece, its own page `/scm/ds/:dsNo` (the sticker QR opens it). Backend `backend/src/scm/routes/dead-stock.ts`, libs `backend/src/scm/lib/dead-stock-*.ts`, `ds-pool-label.ts`, `ds-sofa-sets.ts`. Table `scm.dead_stock_tags`, first-seen dates `scm.dead_stock_seen`.

## What a DS number is
- Format `<company doc prefix>DS<nnn>`: `HC-DS001`, `2990-DS014`. Minted per company, never reused.
- The DS number IS the lot's `batch_no`. FIFO, DO picking, returns, stock takes and transfers carry it with no special path.
- Given two ways only: a stock transfer line ticked "Give DS number" (same warehouse allowed, the relabel moves one unit out of its source batch and in under the DS number), or a stock adjustment (+) line ticked "Give DS number" (Add stock).
- Consignment stock (PC Order / PC Receive batches) can never get a DS number; `fn_stock_transfer_apply` refuses it.
- Sofa pieces renumbered from one batch keep that batch as `set_key`, so a set still matches from one dye lot.

## Status (worked out on read, never stored)
- FREE: on hand, no order stands on it. MATCHED: on hand and an order line stands on it (allocator) or holds it by hand. SHIPPED: left through a DO. VOID: left any other way, or its transfer was cancelled, or taken off for a purchase return.

## Rules
- Company scope: every read and write carries `company_id`; the allocator is the only all-company walk.
- Allocation is from the DS side only: "Allocate to SO" lists lines with the same item and exact variant, live, Processing Date set, not on hold, not covered, earliest delivery first. Release on the DS side. SO screens only show "Take DS at rack X".
- A hand-allocated piece is that line's own batch (taken first, like its own PO) and nobody else's.
- Pooled lines prefer DS pieces and carry the DS number in `allocated_batch_no`. Lines on non-DS stock behave as before.
- Condition GOOD / MINOR_DEFECT / DAMAGED, audited. DAMAGED is never given to an order by the allocator or counted as MRP supply; it cannot be allocated by hand and cannot be set while a hand allocation holds it. MINOR_DEFECT asks for confirmation before allocating.
- Edit value changes the open lot's unit cost only. Reason required, refused once SHIPPED or out of stock, audited. No journal. Permission `scm.warehouse.adjustments`.
- Write off posts a stock adjustment (-1, DAMAGE or WRITEOFF) at the lot cost. The adjustment route refuses a decrease on a DS piece an order holds.
- Return to supplier: needs a PO behind the piece (its source batch is a PO number of the company) and FREE status. It posts a same-warehouse transfer that takes the DS number off (back to the PO batch), voids the tag, then opens the purchase return for that PO. Permission `scm.warehouse.transfers` plus the purchase return's own.
- Racks are real `scm.warehouse_racks` rows; every rack change writes the rack ledger.
- Why dead: from the piece's own documents only; "Unknown" when nothing proves a cause. A lot from the AutoCount cut-over (`AC_CUTOVER`) is "Opening stock from AutoCount (before the ERP)" and shows "AC opening" in the Number column.
- New this week: `dead_stock_seen.first_seen`, one row per (warehouse, item, variant) of the dead list, inserted by the 15-minute Procurement Overview cron (and on a page read); never moved. The company's first stamping day is the baseline: a piece stamped that day was already dead and is never counted as new.
- Dead, Houzs bound categories (owner 2026-12-16): a unit a live order holds (own PO, READY pin, DS by hand) is never dead; a free unit with no DS number is dead even if an order anywhere wants it; a free DS unit is needed/buffer only against open orders of its own warehouse. 2990 keeps one pool across locations (dated = needed, undated = buffer).
- Now wanted: open SO lines (same rules as Allocate) for the same item and canonical variant.
- Transfer button reuses MRP transfer suggestions (`/mrp/transfer-suggestions/approve`), company 1 only, same rules as MRP.

## Gotchas
- A DS lot typed by hand as a batch on an adjustment (+) is refused; tick Give DS number instead.
- `/dead-stock/pieces` reads the Procurement Overview dead list (cached); a piece appears once that cache refreshes.
