# Stock Adjustment

Manual stock correction (found stock, recount, damage, write-off) as a numbered document: `scm.stock_adjustments` (header, one warehouse) + `scm.stock_adjustment_lines` (the current lines). Number `<prefix>SA-YYMM-NNN` (`HC-SA-2610-001`), minted through the doc-number counter. Posted on create; there is no draft. Status `POSTED` or `CANCELLED`.

## Statuses and flow

- `POST /inventory/adjustments` `{ warehouseId, notes?, lines: [...] }` mints the number, inserts header + lines, and writes one signed `ADJUSTMENT` movement per line in ONE insert statement, so a failure moves nothing (the header and lines are then deleted). Found stock (+) is inserted before write-offs (-).
- The pre-document single-row body (`{ itemCode, qtyDelta, ... }`) is still accepted as a one-line document.
- `PATCH /inventory/adjustments/:id` `{ notes?, lines? }`. `lines` is a FULL replace. Per (item, variant_key, batch_no) bucket the route compares the new net with what the document's movements already moved, and writes ONE signed `ADJUSTMENT` for each bucket whose net changed. A bucket that is unchanged gets no movement, so a reason or notes fix moves no stock.
- `GET /inventory/adjustments` (list with lines) and `GET /inventory/adjustments/:id`. The list's `dateFrom` / `dateTo` are Malaysian calendar days over `created_at` (from 00:00 MYT on `dateFrom` to before 00:00 MYT the day after `dateTo`, 2026-11-10); a date that is not `YYYY-MM-DD` is 400 `invalid_date`.
- Pages: `/scm/stock-adjustments` (one row per document), `/:id` (detail, History, Edit, Cancel), `/:id/edit` (the New form seeded from the saved lines), `/new`.

## Permissions

- Everything under `/inventory/adjustments/*` is gated on `scm.warehouse.adjustments`, NOT `scm.warehouse.inventory`. The router is mounted before the broad `/inventory/*` guard; its guard must stay a wildcard or `/:id` would be unguarded.

## Rules that must not break

- Every movement carries `source_doc_type = 'ADJUSTMENT'`, `source_doc_id = header id`, `source_doc_no = adjustment_no`. What a document has moved is read from those movements, never from its lines.
- Company 1 (Houzs) only: a found-stock line with no batch takes the adjustment number as its batch (line and movement, `stampDocBatch` in `lib/stock-source-doc.ts`), so the lot and every DO that ships it name this document. An edit keeps a line un-batched when the document already moved it un-batched. An SA-numbered batch is never a PO (`poOfBatch`); it is pooled whole by the allocator and never covers a sofa set (R8: it proves no dye lot; `provesNoDyeLot`). Company 2 (2990) keeps the batch it always got (`stampsDocBatch`).
- A STOCK-TAKE MIRROR adjustment (`source_stock_take_id` set, owner 2026-11-20) is the one document that owns NO movements of its own: a posted stock take minted it (`stock-takes.ts createMirrorAdjustment`) as a record, but the stock moved under the TAKE (`source_doc_type = 'STOCK_TAKE'`). So it is READ-ONLY — `PATCH /:id` refuses `stock_take_adjustment_readonly` (editing it would write movements against this header and double-move) — and it is created / deleted only by the stock take's post / reverse, never here. The frontend hides Edit and marks it "From stock take".
- A write-off (or an edit that lowers a bucket) may not take out more than the bucket's open qty: 422 on create, 409 on edit, nothing written. A null batch means un-batched lots only, except company 1: there a null batch is ONE pool of un-batched lots plus SA / STK document batches (`lib/stock-adjustment-pool.ts`), drawn oldest first and written as one movement per batch it takes; an edit counts those draws back to the null-batch line. PO and typed batches stay their own buckets. The New Adjustment picker shows that pool as one "No batch" bucket (`poolDocBatches`).
- Found stock never enters at RM0: operator cost, else (on an edit that puts written-off stock back) the cost it was written off at, else the bucket's lot cost; no basis at all = 422 `cost_required`.
- A sofa / bedframe increase needs its variant axes (and sofa a batch). On edit only a bucket that changes is gated, so an untouched legacy line never blocks a notes fix.
- Edit and cancel undo exactly: the part of a change that reverses what the document moved names the movement it undoes (`reverses_movement_id`, `lib/adjustment-reversal.ts`), so found stock leaves its own lot and written-off stock returns to the lots it came from; only a move past zero is fresh. Found stock is taken back from whichever of the document's own lots still holds it (newest first); a named reversal is never re-split across the company 1 pool. Edit and cancel group buckets the same way (`asPoolBuckets`). Racks follow the document's own placements (`syncDocRacks`).
- Cancel `POST /:id/cancel` (same permission as edit): refused 409 `goods_already_moved` when the found stock was already used (`reverseWouldGoNegative`), and for a stock-take mirror. Claim, reversal and audit are one transaction (`runScmPgCommand`); the movements are read after the claim. Cancel on a CANCELLED document reverses whatever net is still left, so it is safe to re-run. Edit writes in one transaction too: it claims the header only while not CANCELLED (409 `adjustment_cancelled`) and refuses 409 `adjustment_changed` if the movements changed since it planned. An edit whose found stock was already used is refused like a cancel.
- The warehouse is fixed once saved.
- Every create, edit and cancel writes an `INVENTORY_ADJUSTMENT` audit row (`lines`, `lineCount`, `netQty`, `notes`; edit adds a note naming each bucket corrected).

## Gotchas

- DO-cancel and DR-resync add-backs also use `source_doc_type = 'ADJUSTMENT'` but carry their DO / DR id and number. Only an `SA-`numbered row links to an adjustment page (`stock-adjustment-link.ts`).
- Documents created before 2026-10-07 were backfilled one per old movement; their header id IS the movement id, which keeps their older audit rows on the right document.
- An edited line keeps the variant_key it is stored under unless its SKU or variants change, so a legacy line whose key would recompute differently does not read as a new bucket.
- The New form sends no idempotency key.

## Where the code is

- `backend/src/scm/routes/inventory-adjustments.ts` — API surface.
- `backend/src/scm/lib/stock-adjustment-doc.ts` — line parsing and per-bucket deltas (pure).
- `backend/src/db/migrations-pg/20261007T1100_scm_stock_adjustments.sql`, `20261007T1110_scm_stock_adjustments_backfill.sql`.
- `frontend/src/pages/scm-v2/StockAdjustments.tsx`, `StockAdjustmentDetail.tsx`, `StockAdjustmentNew.tsx` (New + Edit).
