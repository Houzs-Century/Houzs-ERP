# Purchase Consignment Order

An order to a supplier for goods held on consignment — the supplier's stock parked in this warehouse until a settlement turns it into owned stock. A line-for-line clone of the owned-stock Purchase Order with the owned-stock pipeline stripped out. Owned-stock original: `docs/modules/purchase-order.md`.

## Statuses and flow

`SUBMITTED -> PARTIALLY_RECEIVED -> RECEIVED`, plus `CANCELLED`. There is no DRAFT — a PC Order is created directly as `SUBMITTED`; `PATCH /:id/submit` survives only for legacy callers and is a no-op. `CANCELLED` is terminal and is the ONLY way to retire a PC Order — there is no document delete and no Reopen (unlike the owned PO, which has `PATCH /:id/reopen`).

| Method | Path | Purpose |
|---|---|---|
| GET | `/`, `/:id`, `/:id/linked` | List, detail, downstream receives/returns |
| POST | `/` | Create — lands `SUBMITTED` |
| PATCH | `/:id` | Update header — field-level lock once a live PC Receive exists (below) |
| POST/PATCH/DELETE | `/:id/items[/:itemId]` | Line add/update/remove |
| PATCH | `/:id/submit` | Legacy no-op |
| PATCH | `/:id/cancel` | -> `CANCELLED`, terminal. Body `{ cancel_reason }` required (400 `reason_required` if blank) |

PC Receive edit mode has **From Purchase Consignment Order** (GRN "From Purchase Order" twin): `POST /purchase-consignment-receives/:id/items/from-pco` `{ lines: [{ pcOrderItemId, qty }] }`, POSTED receive with no PC Return only; same supplier and company, qty <= live remaining (net of returns the supplier replaces, cancelled receives ignored); line data comes from the PC Order line; lines, PC Order recount and stock IN commit in one transaction.

**ORDER-ONLY — a PC Order writes NO inventory movements.** It is a paper commitment; only its children touch the ledger: PC Receive books stock IN, PC Return books stock OUT.

The lock in front of edits is a downstream lock, not a status lock (a receive counts when its header OR any of its lines names this order — `lib/pco-downstream.ts`; the list/detail "has receipts" flag reads the same helper): once ANY non-CANCELLED PC Receive exists against a PC Order, the whole order becomes read-only (no header edit, no line edit, no cancel — 409 `pco_has_downstream`). Before that, `PATCH /:id` still freezes `supplier_id`/`currency`/`purchase_location_id` once a live PC Receive exists (409 `pco_identity_locked`); dates and notes stay editable.

## Permissions

- One guard, `scm.consignment.po_orders`, over the whole router — covers read and write.

## Rules that must not break

- Never re-add the owned-PO features this clone deliberately dropped — the MRP shortage picker, the From-SO bulk converter, per-line `so_item_id` linkage, or GRN-receipt rollups. None of them apply off the owned-stock pipeline.
- A PC Order must never reach AutoCount — the outbox's `doc_type` vocabulary does not include consignment purchasing.
- The field-level edit lock's column set must be read from the one shared rulebook (`document-policy.ts`'s `PCO_LOCK_COLS`) — don't hand-maintain a second list that can drift from sibling documents.
- To retire a PC Order that already has receipts against it, cancel the PC Receive(s) first (itself cancel-only, no delete), then the PC Order — there is no other way in, since neither document can be deleted. A PC Receive cancel is refused (409 `goods_already_moved`) when its goods have already left the warehouse, and otherwise empties exactly the lot it created; a PC Return cancel refills the lots its OUT drew.
- Changing Receive Into on a POSTED PC Receive moves its stock: an OUT of the old warehouse naming the receive's own IN, and an IN to the new one at the same cost and batch, both sourced to the receive (`lib/pc-receive-relocate.ts`). Refused (409 `goods_already_moved`) when any unit has already left the old warehouse; a cancelled receive keeps its warehouse.
- **Returned goods do not re-open the order unless a replacement is coming.** A PC Return carries `supplier_replaces` (default `false`: sold, display change). Its units go into `purchase_consignment_receive_items.returned_closed_qty` and stay counted as received, so the order stays `RECEIVED`; `true` takes them off and re-opens the line. `returned_qty`, stock and the returnable cap are the same either way. Every reader of "received" goes through `grnLineNetReceived` (`lib/po-net-received.ts`), shared with GRN lines. The owned Purchase Return asks the same question but defaults to Yes (`docs/modules/purchase-return.md`).
- The create-time rollback delete (cleaning up a headerless orphan when a line insert fails mid-create, since there's no cross-statement transaction) is NOT the removed document-delete feature — it must stay; it only ever removes a document that never successfully existed.
- Raised from a product request (`POST /` with `productRequestId`, PC Order New `?fromProductRequest=` seeds one order line per request line): the request must be `APPROVED` and every line must name a SKU, else 409 (`request_not_approved` / `request_already_issued` / `model_not_created`); once the order stands the request reads `PCO_ISSUED` and the header carries `source_product_request_id`. The list and detail answer it as `productRequest` (the list's Product Request column, blank for an order raised without a request). Rules in `docs/modules/product-request.md`.

## Gotchas

- The owned-stock `PurchaseOrder*.tsx` pages are a different module on different tables — a fix here does not apply there and vice versa; don't assume the two stay in sync automatically.
- There is no mobile status-action surface for this module — cancel is desktop-only.
- A PC Order cancelled by mistake cannot be brought back through the API — there is no Reopen; warn a user before they confirm a cancel.
- `GET /:id/linked`-shaped endpoints across the SCM routers used to be missing company scoping (a bare id lookup could resolve another company's document) — this instance is fixed, but confirm scoping explicitly on any new endpoint of this shape rather than assuming the pattern is safe by default.

## Where the code is

- `backend/src/scm/routes/purchase-consignment-orders.ts` — main API surface.
- `backend/src/scm/shared/document-policy.ts` — `PCO_LOCK_COLS`, the shared lock rulebook.
- `frontend/src/pages/scm-v2/PurchaseConsignmentOrders.tsx`, `PurchaseConsignmentOrderDetail.tsx`, `PurchaseConsignmentOrderNew.tsx` — desktop surfaces.
- `frontend/src/vendor/scm/lib/purchase-consignment-order-queries.ts` — query hooks.
- `frontend/src/vendor/scm/lib/variant-editor-groups.ts` — shared fabric/seat/leg editor group rules (with owned-stock PO forms).
