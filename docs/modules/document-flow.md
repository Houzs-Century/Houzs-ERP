# Document flow (convert, cancel, re-convert)

One page for the question "after document X is cancelled, can its source be converted again?". It covers every chain in both companies: company 1 Houzs, company 2 "2990".
The pickers, link contract and caps are in `docs/modules/document-conversion.md`. Approval for cancelling an SO, PO or DO is in `document-cancel-approval.md`. Each module guide has that document's own detail.
All paths are under `backend/src/scm/` unless the line says otherwise.

## Statuses and flow

The rule that answers most questions: **remaining quantity is recomputed from live documents; it is never decremented.**
- A cancelled document drops out of the sum, which frees exactly its own quantity, once. Nothing restores it twice.
- A DRAFT never consumes the source's quantity. The cap is checked again when the draft is confirmed or posted.
- The sales chain recomputes remaining live on every read (`lib/do-line-remaining.ts`, `lib/so-deliverable-remaining.ts`).
- The purchase chain keeps stored counters, but every one is recomputed from live POSTED rows: `recomputePoReceived`, `recomputeGrnInvoiced`, `grn_items.returned_qty`, PC `received_qty` / `returned_qty`.

A cancel is refused while a live downstream document exists (`lib/downstream-lock.ts`). Cancel the newest document first and work back up the chain.

Cancelled is FINAL for: SO (except an order migrated from AutoCount), DO, DR, Consignment Note, Consignment Return, PC Order, PC Receive, Stock Transfer and Credit Note.
These can be reopened: PO (CANCELLED -> SUBMITTED), Sales Invoice (CANCELLED -> SENT), Stock Take (CANCELLED -> OPEN), Consignment Order and Trip.

### Sales chain

| Document | Converts into | Cancel is refused when | Cancel does | Source convertible again? |
|---|---|---|---|---|
| Sales Order | DO (partial, by line), PO (MRP, not once-only) | any live DO or SI on the order (`downstream-lock.ts:163`, `routes/mfg-sales-orders.ts:3604`). Cancelling also needs two approvals. | Deposit becomes customer credit. PWP vouchers are voided. PO allocation is released (#6182). Final (`mfg-sales-orders.ts:3594`). | n/a. Use Copy as new. |
| SO amendment | changes the SO in place | n/a | n/a | A line on any live DO or SI, drafts included, is frozen (`lib/so-revision.ts:269`). The database refuses a qty below delivered. |
| Delivery Order | SI (LOADED onward), DR (delivered) | a live DR whose HEADER names this DO, or a live SI by header or line (`downstream-lock.ts:319-331`; DB trigger `20261014T1310`) | Flips status, then reverses the OUT at the movements' own batch and cost (`routes/delivery-orders-mfg.ts:3577`, `:3634`). Returns racks, recomputes allocation, re-derives SO status (`:3647`). Final (`:3466`). | **Yes, exactly the freed qty.** SO line remaining = qty - delivered + returned, where delivered counts only non-DRAFT, non-CANCELLED DOs (`so-deliverable-remaining.ts:264`). SO goes SHIPPED/DELIVERED -> READY_TO_SHIP (`lib/so-delivery-sync.ts:302`). |
| Sales Invoice | credit note knock-offs, payments | never: any status, PAID included (`routes/sales-invoices.ts:279`) | Reverses revenue, cancels the deposit close-out notes, drops knock-offs, turns paid into customer credit (`:1448-1538`). | **Yes.** DO remaining = delivered - invoiced - returned. Live, drafts count, cancelled excluded (`do-line-remaining.ts:250`, `:309`). The DO has no INVOICED status to revert. |
| Deposit invoice | closed by a credit note when the final SI posts revenue | while any note stands against it (`backend/src/acc/deposit-invoices.ts:373`) | Reverses the journal. If the final SI is cancelled, its close-out notes are cancelled and the deposit stands again (`:649-670`). | n/a |
| Credit Note | knocks off SIs | never | Contra entry. Removes knock-offs and re-derives the SIs' paid status (`backend/src/acc/credit-note-allocations.ts:313`). No reopen. | **Yes.** The DR's credited units are counted from live notes only (`lib/cn-from-return.ts:180-212`). |
| Delivery Return | Credit Note (Finance, from the return page) | a live credit note covers its units (`routes/delivery-returns.ts:1131`); the returned goods have gone out again (`:1133`); cancelling would put the SO line over its ordered qty because a later DO re-shipped (`:1165`) | Atomic: the status flip and the stock drain commit together. Then allocation and SO status are recomputed. Final (`:1123`). | **Yes.** DO returnable = delivered - returned, independent of invoicing (`do-line-remaining.ts:339`). |

Delivery Return, what posting it does:
- Stock comes IN to the SO line's warehouse. If the SO line has none, the DO's warehouse; otherwise the return header's warehouse or the company default (`lib/delivery-return-stock.ts:66`).
- Cost is the DO line's cost (`source-cost.ts`).
- Houzs hard-bound lines re-enter under the batch the DO OUT was stamped with. Anything shipped un-batched comes back un-batched.
- The DO is unchanged, and stays locked against cancel while the return is live.
- **The SO line owes the returned qty again.** Remaining goes back up, and the SO is released from SHIPPED/DELIVERED to READY_TO_SHIP so a new DO can re-ship it (`so-delivery-sync.ts:116-126`, `:302`). A CLOSED order is not released.
- If the goods will not be re-delivered, the salesperson must use "Close remaining" on the SO.
- Ready allocation nets the return as owed (`lib/so-stock-allocation.ts:797`).
- **MRP does not count it**: MRP demand = qty - delivered, gross of returns (`routes/mrp.ts:540`).
- Money: the return does not touch the SI, AR or GL. Finance raises a credit note from the return, priced at what the invoice charged.

### Purchase chain

| Document | Converts into | Cancel is refused when | Cancel does | Source convertible again? |
|---|---|---|---|---|
| Purchase Order | GRN (SUBMITTED / PARTIALLY_RECEIVED, not held; cap = qty - received_qty) | RECEIVED; any live GRN by header or line, drafts included (`downstream-lock.ts:283-299`); a drop-ship DO went out | No stock. Releases SO quota and allocation slices, queues the AutoCount cancel (`routes/mfg-purchase-orders.ts:3053-3113`). | Reopen -> SUBMITTED re-claims SO quota, but not the allocation slices (`:3149`). |
| PO amendment | changes the PO in place | n/a | n/a | qty may not go below received_qty, which counts posted GRNs only (`lib/po-revision.ts:136`). |
| GRN | PI, Purchase Return (POSTED, not held) | any line has invoiced_qty or returned_qty > 0 (`downstream-lock.ts:341`, `routes/grns.ts:1588`); the warehouse no longer holds the qty (`lib/grn-reverse-guard.ts`) | DRAFT: flip only. POSTED: reversing OUT on the PO-number batch (`lib/grn-cancel-reversal.ts`). Racks reversed, PO received_qty and status re-derived (`grns.ts:1661`), allocation re-walked. | **Yes, exactly.** received_qty is recomputed from live posted lines. |
| Purchase Invoice | Purchase Return (Raise Return) | PAID (`routes/purchase-invoices.ts:803`) | DRAFT: flip. POSTED: reverses accounting, recomputes invoiced_qty (`:884`), re-costs. | **Yes.** The GRN is invoiceable again. |
| Purchase Return (credit) | n/a | COMPLETED; returned goods already moved on (#6185, `routes/purchase-returns.ts:1016`) | One transaction: flip, stock back IN at the exact batch and cost, then recount of the GRN's returned_qty and the PO's received_qty (`lib/purchase-return-stock.ts:370`). | **Yes.** The GRN is returnable again. |
| Purchase Return (REPAIR) | n/a | as credit | Also drains the repair-warehouse IN. REPAIR lines are locked (`purchase-returns.ts:1130`). | REPAIR is outside returned_qty. Caps subtract repair-held units instead (`lib/purchase-return-repair-held.ts`). |

Houzs: sofa, bedframe and (SP) lines are hard-bound to their PO, so their stock batch = PO number. 2990 pools stock by variant (`lib/binding-mode.ts`). The cancel code is the same for both companies.

### Stock and consignment chain

| Document | Converts into | Cancel is refused when | Cancel does | Source convertible again? |
|---|---|---|---|---|
| Stock Transfer | n/a (created POSTED) | the goods have moved on (`routes/stock-transfers.ts:603`) | Reverses movements at the original cost and batch. A re-cancel retries an unfinished reversal (`:614-643`). Final. | n/a |
| Stock Adjustment | n/a | no cancel. PATCH writes the net change per bucket (`routes/inventory-adjustments.ts:326`). A stock take's adjustments are read-only. | | |
| Stock Take | posts variance adjustments | OPEN -> CANCELLED; POSTED -> reverse (`routes/stock-takes.ts:915`, `:1034`) | Reverse inserts negated adjustments and deletes the mirror (`:1093-1103`). Reopen re-snapshots (`:947`). | n/a |
| Consignment Order | Note (uncapped by ruling) | a live Note (`routes/consignment-orders.ts:789`) | Status only. Can be reopened. | n/a |
| Consignment Note | Return (cap = note qty - live returns) | a live Return (`routes/consignment-notes.ts:925`) | Stock back IN at the OUT's average cost and batch. Final. | **Yes**, live (`routes/consignment-returns.ts:576-640`). |
| Consignment Return | n/a | none | Stock goes OUT again (`consignment-returns.ts:965`). Final. | **Yes.** The note is returnable again. |
| PC Order | PC Receive (cap = qty - received_qty) | a live receive whose HEADER names this PCO (`routes/purchase-consignment-orders.ts:71`) | Final, reason required. | n/a |
| PC Receive | PC Return (cap = accepted - returned_qty) | a live return; goods moved on (`routes/purchase-consignment-receives.ts:898-902`) | Stock OUT on batch = PC order number, PCO counter recomputed (`:919`). Final. | **Yes**, live (`:294-356`). |
| PC Return | n/a | COMPLETED | Counter restored live, stock back IN (`routes/purchase-consignment-returns.ts:699-705`). | **Yes.** |

### TMS (trips)

- A trip carries DOs as stops (`routes/trips.ts`). Statuses PLANNED / IN_PROGRESS / COMPLETED / CANCELLED have no transition table (`:955-993`).
- Cancelling or deleting a trip only clears the board override on its DOs (`lib/tripReconcile.ts`). DO status and stock are untouched.
- Cancelling a DO does not remove its stop. The trip only reads stops to start itself when a DO goes IN_TRANSIT (`delivery-orders-mfg.ts:3666`).

## Permissions

- A convert rides the DESTINATION route's area guard (`document-conversion.md` §Permissions).
- Cancel: SO needs a request and two signatures; PO and DO need a reason only (`document-cancel-approval.md`). Every other document uses its own area guard.

## Rules that must not break

- Never add a decrement-style counter or a document-level "converted" flag. Remaining is recomputed from live rows, which is why cancel frees exactly once.
- A new downstream document type must be added to `lib/downstream-lock.ts`, found by its LINE links as well as its header. A header names only the FIRST source when one document is merged from several.
- A cancel that moves stock must check `reverseWouldGoNegative` (`lib/stock-reverse-guard.ts`) before it flips. It should also flip and move stock in one transaction, as DR and Purchase Return do.
- A convert must refuse a CANCELLED source on the API, not only in the picker.
- After any cancel or return on the sales chain, call `syncSoDeliveredFromDo` for every SO the lines touch. SO status is derived both ways: advance to SHIPPED/DELIVERED, release to READY_TO_SHIP.

## Gotchas

- A Delivery Return merged from several DOs stores only the first DO on its header (`routes/delivery-returns.ts:762`). The DR lock on DO cancel reads the header only (`downstream-lock.ts:323`). The SO re-open reads only the first DO's SO (`:180-195`).
- DO cancel flips status before it reverses stock (`delivery-orders-mfg.ts:3577`, then `:3636`). A failed reversal returns 200 with `movementErrors`. Cancelling again retries it (`:3461`).
- A GRN lock counts posted PI lines only, so a GRN with a DRAFT PI can be cancelled.
- PC Order lock reads the receive header only. A receive merged from several PCOs names the first.
- A cancelled DO's stop stays on its trip.
- An SI that is cancelled cannot have its lines edited. The correction path is to cancel it and raise a new one.

## Where the code is

- Locks: `lib/downstream-lock.ts`, `lib/stock-reverse-guard.ts`, `lib/grn-reverse-guard.ts`.
- Sales remaining and status: `lib/do-line-remaining.ts`, `lib/so-deliverable-remaining.ts`, `lib/so-delivery-sync.ts`, `lib/so-stock-allocation.ts`, `lib/mrp-delivered.ts`.
- Cancel handlers: `routes/delivery-orders-mfg.ts` (`patchDeliveryOrderStatusHandler`), `routes/delivery-returns.ts` (`patchDeliveryReturnStatusHandler`), `routes/sales-invoices.ts`, `routes/mfg-sales-orders.ts`, `routes/mfg-purchase-orders.ts`, `routes/grns.ts`, `routes/purchase-invoices.ts`, `routes/purchase-returns.ts`, `routes/stock-transfers.ts`, `routes/stock-takes.ts`, `routes/consignment-*.ts`, `routes/purchase-consignment-*.ts`, `routes/trips.ts`.
- Stock reversal: `lib/delivery-return-stock.ts`, `lib/purchase-return-stock.ts`, `lib/grn-cancel-reversal.ts`, `lib/inventory-movements.ts`.
- Money: `backend/src/acc/deposit-invoices.ts`, `backend/src/acc/credit-notes.ts`, `backend/src/acc/credit-note-allocations.ts`, `lib/cn-from-return.ts`.
