# Stock Transfer

Warehouse-to-warehouse stock movement — `scm.stock_transfers` + `scm.stock_transfer_lines`. POSTED on create -> CANCELLED -> (Reopen) POSTED. There is no draft stage. `PATCH /:id` edits header Notes at any status; editing items (SKU/variant/qty/line notes) is POSTED-only and reverses + re-applies the movements. The warehouse pair itself is never editable — cancel and re-create for that.

## Statuses and flow

- `POST /stock-transfers` creates AND posts in one call — mints the doc number, inserts the header as `POSTED`, inserts lines, writes the movements. A `DRAFT` request is explicitly refused.
- `PATCH /:id/post` is a back-compat idempotent no-op; a non-posted row 409s.
- `PATCH /:id/cancel` moves `POSTED -> CANCELLED` and reverses the paired movements; refused (409 `goods_already_moved`) when the destination has already sent the goods on. `DELETE` is disabled — cancel is the only way out.
- `PATCH /:id/reopen` (body `reason`, required) moves a CANCELLED transfer's goods again under the same number and sets it POSTED. Refused, with nothing changed: when the sending warehouse holds less than any line today (409 `insufficient_stock` with `shortages`; a strict line is checked against its own batch) — unlike create, which lets the source go short; while the cancel has not moved all the stock back (`cancel_unfinished`); for a DS transfer (`ds_transfer_locked`). The status is claimed first (CANCELLED + the same `cancelled_at`), then `writeTransferMovements` runs; if that fails the header goes back to CANCELLED with its old receipt stamp. A reopen clears `cancelled_at` and, when `ack_required`, the acknowledgement, so the receiver confirms again. The reason lives only in the REOPEN audit row. A later cancel undoes only the reopen's movements (`pairReversalRows` skips movements already reversed).
- `PATCH /:id` body carries two independent things: `notes` (header, any status, plain column write) and `items` (POSTED only — a FULL replace of the line list: SKU/variant/qty/line-notes). An `items` edit reverses every movement the transfer wrote (`reverseMovements`, same helper Cancel uses), replaces the lines, then re-applies via `fn_stock_transfer_apply` — un-post + re-post under the same doc id/number. Every new (item, variant) bucket's requested qty is checked against on-hand at the source warehouse BEFORE anything is written (today's open qty + however much of that same bucket the transfer's OLD lines already took, since reversal returns exactly that) — a bucket that would go negative 409s (`insufficient_stock`) with nothing touched. The warehouse pair itself is not editable.
- After a successful post, the create screen locks (Post button replaced by "Open transfer" / "New stock transfer") — "New" remounts the form rather than navigating or resetting fields, because each create screen mints one idempotency key per mount and a same-route navigation is a router no-op that would let the next, different transfer go out under the first one's key.
- Receipt acknowledgement: a transfer created since migration 20261214T1900 carries `ack_required` and waits for one `POST /:id/acknowledge`, which stamps `acknowledged_at` / `acknowledged_by` / `acknowledged_by_name` and writes a history row. It records that the goods arrived; stock, cost and racks do not move, and the status stays POSTED. Pressing it twice keeps the first stamp. A CANCELLED transfer is refused. `GET /?ack=pending` lists the waiting ones; `GET /awaiting-ack/count` feeds the sidebar count on Transfers (`transfer-acknowledgements`). It can be pressed on the list as well as on the transfer (desktop Receipt column and cards: one press; phone card: with the phone's confirm question), and a list row or card opens in place to show its items, without money.
- The right-click menu offers only Open, Print and Cancel — no Confirm (the document is POSTED at the moment it's created), no convert/transfer-to (it is the end of its own document chain). The detail page itself has an Edit button (next to History/Print, beside the status pill, and as a row action on the main list) that unlocks Notes and, while POSTED, the line SKU/variant/qty.

## Permissions

- Mounted under the standard SCM warehouse area guard; read and write share one gate.
- Acknowledging is the position capability `scm.transfer.acknowledge` (Team > Roles & Permissions, seeded to Logistic Admin) and nothing else: transfer edit access does not grant it, so the person who posts a transfer does not confirm its arrival. A holder may read transfers and post the acknowledgement without transfer edit access (`readBypass` / `writeBypass` on the mount).
- Needs lorry: the new-transfer form (desktop and phone) requires a Yes / No answer, stored as `needs_delivery` (null on older transfers and on a client that did not ask). A POSTED transfer with Yes and no non-cancelled `dp_orders` row carrying its `stock_transfer_id` is on `GET /awaiting-delivery`, which feeds the pop-up `TransferDeliveryNotice` (polled every minute, both shells). Arrange opens Delivery Planning with `?newTransfer=<id>`, which opens the new-job drawer on Transfer item with that transfer picked; saving the job clears the notice. `POST /:id/delivery-not-needed` flips Yes to No. All of it is the position capability `scm.transfer.arrange_delivery` (seeded to Logistic Admin); the phone lists and clears but cannot create the job.
- Transfer not received (a reminder, nothing is blocked): stock moves at posting, so MRP can read an order READY before the goods arrive. While a POSTED transfer waits for its acknowledgement, an SO line whose on-hand cover in MRP needs those units carries `transfer_pending` (the transfer number) on `GET /mfg-sales-orders/:docNo/items` and `/coverage`, and its SO row on the Delivery Planning board carries the same field; both shells show "Transfer not received". Rule and loader: `backend/src/scm/lib/transfer-not-received.ts`. Acknowledging clears it.

## Rules that must not break

- The whole transfer's stock movement (every line's paired OUT@source + IN@destination) is written in ONE database transaction (`fn_stock_transfer_apply`) — any failure rolls back the entire transfer; nothing is ever left half-moved.
- Each destination lot is one source lot carried over: `fn_stock_transfer_apply` reads what the OUT consumed and writes one IN per (batch, unit cost), so two batches at two prices arrive as two lots, and units from an unbatched lot arrive unbatched (migration 20261201T1700). A short OUT's residual arrives unbatched at the consumed average.
- The payload `batch_no` (sent only when the source bucket holds exactly one batch) only steers which source lots the OUT drains first; it is never stamped on the destination. A line that stores its own `stock_transfer_lines.batch_no` (MRP transfer suggestions) is sent with `strict_batch`: its OUT must draw exactly that batch or the whole transfer rolls back (migration 20261203T1200). A line stored with `strict_batch` and no batch may draw only unbatched lots (20261203T1300); strict lines are sent first. Manual lines leave both unset.
- A failed apply auto-cancels the header (422 `transfer_movements_failed`) — a transfer that did not complete must never be left looking posted.
- Cancel reverses movements rather than deleting them, and is idempotent both by the status-flip gate and by skipping any bucket whose signed net is already zero. Each reversing row names the movement it undoes (`reverses_movement_id`), so the source lots are refilled at their own batch and cost and only the destination lots this transfer created are emptied (migration 20261201T2100).
- Both warehouse ids must be proved to belong to the active company before anything is written, on both create and cancel — the FIFO consumer keys on `(warehouse_id, item_code, variant_key)` with no company argument, so an unproven cross-company warehouse id would consume the other company's lots at their cost.
- The printed sheet must never state a money figure — only quantity (labelled TOTAL QTY) — the cost side of a transfer lives only in the movement rows, not on the document.

## Gotchas

- Don't reset a create form's fields and reuse the same route for "start the next one" — mint a fresh mount (and therefore a fresh idempotency key), or the next transfer can replay or collide with the previous one's key.
- An item/qty edit on a POSTED transfer reverses + re-applies ALL of that transfer's lines, not just the one(s) that changed — the availability check and reversal both operate bucket-wide (per item+variant), not per line-id, because `reverseMovements` nets by bucket. A single-line "surgical" edit is not how this works under the hood.
- The warehouse pair is still not editable, ever — only Notes and the line list (SKU/variant/qty/notes). Changing warehouses needs Cancel + a new transfer.
- The printed sheet renders the server's saved rows, not the create/detail page's in-memory draft — a draft's dropped fields (like `variant_key`) are exactly what a warehouse hand-off sheet needs to say, so printing must read from the saved record.
- Stock Adjustment's "New" flow uses the same remount pattern but currently sends no idempotency key at all — don't assume it has the same replay protection as Stock Transfer.

## Where the code is

- `backend/src/scm/routes/stock-transfers.ts` — API surface.
- `backend/src/scm/lib/stock-transfer-atomic.ts` — `buildTransferPayload`.
- `backend/src/scm/routes/stock-transfer-reopen.ts`, `lib/stock-transfer-reopen.ts` — Reopen; `frontend/src/pages/scm-v2/StockTransferReopen.tsx` — its dialogs.
- `backend/src/scm/lib/transfer-acknowledge.ts` — the acknowledge capability gate and the waiting count.
- `backend/src/scm/lib/transfer-delivery-need.ts` — the arrange-delivery capability gate; `frontend/src/components/TransferDeliveryNotice.tsx` — the pop-up.
- `backend/src/db/migrations-pg/0192_scm_stock_transfer_atomic.sql` — `fn_stock_transfer_apply`.
- `frontend/src/pages/scm-v2/StockTransfersListV2.tsx`, `StockTransferNew.tsx`, `StockTransferDetail.tsx` — desktop surfaces.
- `frontend/src/mobile/MobileStockTransferNew.tsx` — mobile create.
- `frontend/src/components/AcknowledgeTransferButton.tsx`, `StockTransferLinesExpansion.tsx`, `frontend/src/mobile/MobileTransferCardFooter.tsx` — acknowledge and items on the lists.
- `frontend/src/vendor/scm/lib/stock-transfer-pdf.ts` — printed document.
- `frontend/src/lib/freshMount.tsx` — the remount-for-fresh-idempotency-key helper.
