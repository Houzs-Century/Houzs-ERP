# Consignment Status Alignment

Six consignment documents clone the sales/purchase chain's tables and reuse their exact Postgres status enums, but the UI and automation that drive sales-chain statuses were not carried over. This page tracks what is actually live today versus what the database merely allows, and known gaps that block treating the two chains as equivalent.

| Consignment doc | Mirrors | Table (status type) |
|---|---|---|
| Consignment Order (CO) | Sales Order | `consignment_sales_orders` (`mfg_so_status`) |
| Consignment Note (CN) | Delivery Order | `consignment_delivery_orders` (`do_status`) |
| Consignment Return (CR) | Delivery Return | `consignment_delivery_returns` (`delivery_return_status`) |
| PC Order (PCO) | Purchase Order | `purchase_consignment_orders` (`po_status`) |
| PC Receive (PCR) | GRN | `purchase_consignment_receives` (`grn_status`) |
| PC Return (PCT) | Purchase Return | `purchase_consignment_returns` (`purchase_return_status`) |

The consignment chain has no invoice document — there is no fact an `INVOICED` status could ever point to on any of the six.

## Statuses and flow

- CO today only ever reaches `CONFIRMED` (on create) or `CANCELLED` (list right-click) — the shared enum accepts all nine Sales Order values (`ON_HOLD`, `IN_PRODUCTION`, `READY_TO_SHIP`, `SHIPPED`, `DELIVERED`, `INVOICED` included) but nothing writes them.
- Cancelling a CN refills the exact lots its ship-out drew; cancelling a consignment return empties the lot it created and is refused (409 `goods_already_moved`) when those goods moved on (`lib/reversal-pairing.ts`, migration 20261201T2100).
- CN today only ever reaches `DISPATCHED` (written at create — consignment goods count as "out" the moment the note is raised, there is no `LOADED`/confirm step) or `CANCELLED`.
- `READY_TO_SHIP` and `DELIVERED` have no automation for CO: `so-stock-allocation.ts` and `so-delivery-sync.ts` do not read any consignment table.
- PCO / PCR already accept `ON_HOLD` in their shared enum (inherited from the PO/GRN migrations) but no button anywhere sets it yet.

## Rules that must not break

- ON LOAN (owner 2026-12-08): each company has one hidden inactive warehouse of type `loan` (code `ON LOAN`). A shipped CN writes OUT of the source warehouse and the same units IN to ON LOAN at the OUT's value; a CR takes them back out of ON LOAN (naming the note's loan IN); cancel undoes each leg exactly. A note posted before ON LOAN existed has no loan leg, and its returns keep the old behaviour (`lib/loan-warehouse.ts`).
- ON LOAN stock is never promised (`NON_SELLING_WAREHOUSE_TYPES`), never dead stock, MRP free stock or a transfer source (`locationKindOf` -> `loan`), and books to the `others` stock bucket.
- Exit A: a DO line whose SO line is linked to a shipped, on-loan, not fully returned CN line of the same item ships from ON LOAN (`resolveDoLineWarehouses`). Cost of goods is the loan lot's cost. The link cannot change once that SO line has shipped (409 `so_line_already_delivered`).
- A CN cancel or line cut, or a CR, that would take back units a DO already shipped from ON LOAN is refused (`goods_already_moved` / movement error naming the item).
- Transfer to Sales Order (owner 2026-12-08, CN -> SO -> DO -> SI): CN / CO list menu, drawer, detail and phone detail open a new SO seeded from the loaner (`?fromConsignmentNote=` id / `?fromConsignmentOrder=` doc no; customer + lines not yet linked; a RM 0 line is priced by the catalog). On save each seeded line is linked back (`so_item_id`, the loaner link), which is also what draws the SO -> CN/CO edge on the Relationship Map. Once any line is linked the entry shows the SO number instead (`lib/consignmentToSo.ts`).
- Consignment order/note/return line `item_group` is resolved server-side from `mfg_products.category` by item code (`resolveItemGroups` / `lib/sku-category.ts`), company-scoped — never trust the client-supplied `itemGroup` for the stock-bucket key.
- Header date-pair PATCHes (processing/delivery date) go through `effectiveDateAfterPatch` (`scm/lib/date-coerce.ts`) — `undefined` means "not mentioned", `null` or `""` both mean "clear". Do not treat `null` as "not mentioned".

## Gotchas

- The CN status PATCH writes a non-cancel status only over the status it read (compare-and-set); a note that changed in between answers 409 `status_changed`, so a late write cannot revive a cancelled note.
- The status PATCH endpoints (CO, CR) accept any string the Postgres enum allows, uppercased, with no legal-value whitelist or transition table — a status with no UI button (e.g. CO's `ON_HOLD`) can still be set through the API alone. The CN endpoint refuses a value outside `DO_STATUSES` (the `scm.do_status` enum it shares with Delivery Orders) with `400 invalid_status` since 2026-11-10; it still has no transition table.
- `purchase-consignment-receives.ts`'s `recomputePcoReceived` only excludes `CANCELLED` POs from its recompute, not `ON_HOLD` — putting a PCO on hold and then receiving against it silently clears the hold. Treat PCO Hold as unsafe to rely on until this is fixed.
- CO cancellation is not final (the list has a "Reopen SO" action that revives a cancelled CO) — unlike the Sales Order, where cancellation is final. Do not assume a cancelled CO is permanently closed.
- CN, CR and PCT list pages each keep their own copy of the status-label dictionary instead of reading a shared one — a vocabulary change made in one place is not guaranteed to reach all three.
- Some list tabs (CR's `REFUNDED`, PCR's `CLOSED`, PCT's `COMPLETED`) have no button anywhere that can produce that status — an empty tab does not prove nothing belongs there, it may mean nothing can reach it yet.
- Before adding Hold or new status automation to any of the six documents, confirm scope with the owner — Delivery Order and Delivery Return themselves have no Hold status either (only the mig-0324 flag columns), so "aligning" consignment alone can create a new mismatch rather than close one.

## History and navigation

- Every successful write on the six documents is recorded in `entity_audit_log` (entity types `CONSIGNMENT_ORDER` keyed by doc_no, `CONSIGNMENT_NOTE`, `CONSIGNMENT_RETURN`, `PC_ORDER`, `PC_RECEIVE`, `PC_RETURN` keyed by id) by one router middleware, `lib/consignment-audit.ts`. It refuses a write up front (409 `audit_trail_unavailable`) when the trail cannot be written. A new handler on these routers is covered automatically.
- Consignment orders take no deposit (owner 2026-12-05). Do not add a payments section.
- Relationship Map is the shared `DocumentRelationshipMapModal` (one row per side: Order -> Note -> Return, PC Order -> PC Receive -> PC Return; `pages/scm-v2/consignment-relationship-map.ts`). View-mode line tables are the shared `DataTable` (`consignment-line-columns.tsx`); edit mode keeps the line cards.
- PC Order "Send to supplier" uses the PO email path (`POST /purchase-consignment-orders/:id/send-to-supplier`): sendable in SUBMITTED / PARTIALLY_RECEIVED / RECEIVED, 60-second resend guard read from the PC_ORDER SEND rows in History, PDF without photos (PC lines carry none).
- Mobile: the six documents use the shared module detail screen like PO / GRN / DO, with the Relationship Map (`flowAnchorForModule`). The Consignment Order shows Total only, no Paid / Balance.

## Where the code is

- `backend/src/scm/routes/consignment-orders.ts`, `consignment-notes.ts`, `consignment-returns.ts` — CO/CN/CR write paths.
- `backend/src/scm/routes/purchase-consignment-receives.ts` — PCR, `recomputePcoReceived`.
- `backend/src/scm/lib/sku-category.ts` — `resolveItemGroups`, the shared category resolver.
- `frontend/src/pages/scm-v2/ConsignmentOrders.tsx` — CO list, status labels, right-click menu.
- `backend/src/scm/lib/loan-warehouse.ts` — ON LOAN legs, exit A, the On loan view (`GET /consignment-notes/on-loan`); `backend/scripts/rebook-cn-into-loan-warehouse.mjs` re-books notes shipped before ON LOAN.
- `backend/scripts/check-consignment-status-census.mjs` — read-only census of live status values and row counts per document.
