# Stock Adjustment

Manual stock correction (found stock, recount, damage, write-off) as a numbered document: `scm.stock_adjustments` (header, one warehouse) + `scm.stock_adjustment_lines` (the current lines). Number `<prefix>SA-YYMM-NNN` (`HC-SA-2610-001`), minted through the doc-number counter. Posted on create (status POSTED, shown as Confirmed); there is no draft. Status POSTED or CANCELLED.

## Statuses and flow

- `POST /inventory/adjustments` `{ warehouseId, notes?, lines: [...] }` mints the number, inserts header + lines, and writes one signed `ADJUSTMENT` movement per line in ONE insert statement, so a failure moves nothing (the header and lines are then deleted). Found stock (+) is inserted before write-offs (-).
- The pre-document single-row body (`{ itemCode, qtyDelta, ... }`) is still accepted as a one-line document.
- `PATCH /inventory/adjustments/:id` `{ notes?, lines? }`. `lines` is a FULL replace. Per (item, variant_key, batch_no) bucket the route compares the new net with what the document's movements already moved, and writes ONE signed `ADJUSTMENT` for each bucket whose net changed. A bucket that is unchanged gets no movement, so a reason or notes fix moves no stock.
- `GET /inventory/adjustments` (list with lines) and `GET /inventory/adjustments/:id`. The list's `dateFrom` / `dateTo` are Malaysian calendar days over `created_at` (from 00:00 MYT on `dateFrom` to before 00:00 MYT the day after `dateTo`, 2026-11-10); a date that is not `YYYY-MM-DD` is 400 `invalid_date`.
- Pages: `/scm/stock-adjustments` (one row per document), `/:id` (detail, History, Edit), `/:id/edit` (the New form seeded from the saved lines), `/new`.

## Permissions

- Everything under `/inventory/adjustments/*` is gated on `scm.warehouse.adjustments`, NOT `scm.warehouse.inventory`. The router is mounted before the broad `/inventory/*` guard; its guard must stay a wildcard or `/:id` would be unguarded.

## Rules that must not break

- Every movement carries `source_doc_type = 'ADJUSTMENT'`, `source_doc_id = header id`, `source_doc_no = adjustment_no`. What a document has moved is read from those movements, never from its lines.
- Company 1 (Houzs) only: a found-stock line with no batch takes the adjustment number as its batch (line and movement, `stampDocBatch` in `lib/stock-source-doc.ts`), so the lot and every DO that ships it name this document. An edit keeps a line un-batched when the document already moved it un-batched. An SA-numbered batch is never a PO (`poOfBatch`); it is pooled whole by the allocator and never covers a sofa set (R8: it proves no dye lot; `provesNoDyeLot`). Company 2 (2990) keeps the batch it always got (`stampsDocBatch`).
- A typed batch is free text. One that reads as another company's PO / PC Order / PC Receive / GRN number (`2990-PO-…` on Houzs) is refused (400 `batch_other_company`, `foreignBatchError`). Where a lot's source is shown (SO Source column, MRP transfer lots, inventory lot Source, desktop and mobile) an adjustment reads as its line, `<SA no>-<line_no, 3 digits>` (`stock_adjustment_lines.line_no`, matched by item, variant, batch; `lib/stock-lot-origin.ts`). A typed batch that is a PO of the same company shows as that PO; any other typed batch shows first, with the line ref after it. Owner 2026-12-08 (option A): on Houzs an increase whose batch is a real own PO number is received against that PO line, like a GRN, up to the line's outstanding (qty - received - earlier adjustments); the rest is free stock under that batch (`lib/adjustment-po-receipts.ts`, read by `loadHardBoundBatchInputs`, so MRP and the allocator agree). An own-prefix `PO-` batch that is no PO, or whose PO has no line for the item / variant, is refused (400 `batch_po_mismatch`). A label such as `PO-SAD-001` binds nothing.
- A STOCK-TAKE MIRROR adjustment (`source_stock_take_id` set, owner 2026-11-20) is the one document that owns NO movements of its own: a posted stock take minted it (`stock-takes.ts createMirrorAdjustment`) as a record, but the stock moved under the TAKE (`source_doc_type = 'STOCK_TAKE'`). So it is READ-ONLY — `PATCH /:id` refuses `stock_take_adjustment_readonly` (editing it would write movements against this header and double-move) — and it is created / deleted only by the stock take's post / reverse, never here. The frontend hides Edit and marks it "From stock take".
- A write-off (or an edit that lowers a bucket) may not take out more than the bucket's open qty: 422 on create, 409 on edit, nothing written. A null batch means un-batched lots only, except company 1: there a null batch is ONE pool of un-batched lots plus SA / STK document batches (`lib/stock-adjustment-pool.ts`), drawn oldest first and written as one movement per batch it takes; an edit counts those draws back to the null-batch line. PO and typed batches stay their own buckets. The New Adjustment picker shows that pool as one "No batch" bucket (`poolDocBatches`).
- Found stock never enters at RM0: operator cost, else (on an edit that puts written-off stock back) the cost it was written off at, else the bucket's lot cost; no basis at all = 422 `cost_required`.
- A sofa / bedframe increase needs its variant axes (and sofa a batch). On edit only a bucket that changes is gated, so an untouched legacy line never blocks a notes fix.
- One save per version: the form sends `expectedUpdatedAt`, and `PATCH /:id` claims the header on the `updated_at` it read before any movement. The save that loses gets 409 `stale_document` and moves nothing. `POST /` takes the form's Idempotency-Key, so a repeat click replays the first answer.
- Only a SKU of this company takes stock: an unknown code is refused 400 `unknown_item_code` on create, and on edit when the document did not already hold it.
- Edit undoes exactly: the part of a change that reverses what the document moved names that movement (`reverses_movement_id`, `lib/adjustment-reversal.ts`) and is booked under its batch, so found stock leaves its own lot and written-off stock returns to the lots it came from; only a move past zero is fresh. An edit that takes back found stock already used is refused 409 `goods_already_moved`. A named row is never re-split across the company 1 pool.
- The warehouse is fixed once saved.
- Every create and edit writes an `INVENTORY_ADJUSTMENT` audit row (`lines`, `lineCount`, `netQty`, `notes`; edit adds a note naming each bucket corrected).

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

## Cancel and Reopen (HC-0294)
- Cancel (`POST /:id/cancel`, reason required) writes one opposite ADJUSTMENT row per bucket the document still nets, each naming the row it undoes (`reverses_movement_id`), so the FIFO trigger refills or empties the exact lots. Header goes CANCELLED with `cancelled_at/by` and `cancel_reason`; the lines stay.
- Cancel is refused (`goods_already_moved`) when stock the SA added was already used; nothing is written. The dialog lists the sales orders holding the stock that comes off (`GET /:id/cancel-preview`).
- Reopen (`POST /:id/reopen`, reason required) posts the same lines again at their saved cost and goes back to POSTED. Refused when write-off stock is no longer there (`insufficient_stock`), and for an SA that gave DS numbers (`ds_adjustment_locked`).
- A cancelled SA cannot be edited (`adjustment_cancelled`) and credits no PO line (`liveAdjustmentLines`). Stock-take mirror SAs cannot be cancelled.
