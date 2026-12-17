# Purchase Order (SCM)

The BUY-side document: procurement raises POs to suppliers, by hand or converted from Sales Orders (SO -> PO -> GRN -> PI).
Used by purchasers on desktop (full editor) and phone (list, detail, direct create, add line). Money is integer sen; dates stored UTC, shown DD/MM/YYYY.
A PO moves NO inventory at any status; stock IN happens at GRN post. What it moves is a counter (`mfg_sales_order_items.po_qty_picked`).

## Statuses and flow

- `scm.po_status`: `DRAFT | SUBMITTED | PARTIALLY_RECEIVED | RECEIVED | CANCELLED`; the `ON_HOLD` label stays in the enum for legacy rows only — nothing writes it.
- Create `POST /`: `asDraft: true` -> DRAFT (`submitted_at` null, no quota claimed); otherwise SUBMITTED.
- Confirm `PATCH /:id/confirm` is the ONLY commit verb (DRAFT -> SUBMITTED): stamps `submitted_at`, runs `recomputeSoPicked`; idempotent on SUBMITTED / PARTIALLY_RECEIVED, 409 otherwise. `PATCH /:id/submit` no longer exists.
- Confirm gates: warehouse gap (409 `purchase_location_id_required`) and variant gate (422, every sofa/bedframe line missing core axes listed at once; shared `missingVariantAxes`; fails closed on read error).
- `PARTIALLY_RECEIVED` / `RECEIVED` are derived by `recomputePoReceived` (grns.ts) from live GRN lines; it never resurrects a CANCELLED PO.
- Cancel `PATCH /:id/cancel` -> CANCELLED: body must carry `reason` (`cancelApprovalGuard('PO')`, else 400 `reason_required`, at every status incl. DRAFT); no approval step. Refused on RECEIVED, when a live GRN exists, or when a drop-ship DO OUT shipped against this PO's number. Releases SO quota, deletes the line allocation slices, queues the AutoCount cancel.
- Reopen `PATCH /:id/reopen`: CANCELLED -> SUBMITTED; 409 `cancel_is_final` if the PO has `linked_ac_docno` (AutoCount has no un-cancel — raise a new PO); 409 `so_line_on_other_po` if any linked SO line (direct `so_item_id` or an allocation slice) is already on another live PO (not CANCELLED / DRAFT), naming the SO line and that PO (`lib/po-reopen-conflict.ts`); runs the warehouse gate; stamps `submitted_at`; re-claims quota; allocation slices are NOT restored.
- Hold `PATCH /:id/hold` (shared `document-hold-routes.ts`): sets the marker `on_hold / hold_reason / held_at / held_by`; status is unchanged. List shows real pill + Hold chip; On Hold tab reads the flag.
- No document-level delete. CANCELLED is terminal (reopen aside). Line delete and allocation delete still exist.
- List tabs (`lib/po-status-buckets.ts`): draft, open (SUBMITTED), partial, received, cancelled, on_hold, and `outstanding` = SUBMITTED + PARTIALLY_RECEIVED — a roll-up that overlaps open + partial, so tab counts do not sum to all.
- Revisions: a PO is revised IN PLACE — `revision` bumps, prior version snapshotted to `scm.po_revisions`; number shows as `<po_number>_R<revision-1>` (`poDisplayNumber`) on screen and print. Two engines: `reviseBoundPo` (SO-amendment follow-up, lines re-derived by `rederivePoLineFromSoLine`; the unit cost re-derives only when the line's code or variants move, otherwise the PO's own price is kept) and `applyPoAmendment` (`/po-amendments` router).
- Pre-DO, every PO <-> SO pairing is floating (MRP pooled allocator); `so_item_id` and allocation slices are procurement PROVENANCE. At DO creation the live allocator (`do-live-allocator.ts`) binds `committed_po_batch_no`; post-DO records are anchored history.

## Permissions

- Area `scm.procurement.po` on `/api/scm/mfg-purchase-orders/*` and `/po-amendments/*`: GET needs `view`, POST/PATCH/PUT/DELETE need `edit` — enforced only for `scm_l2_configured` users; others pass on the coarse `scm.access` umbrella; `*` always passes.
- Desktop routes `/scm/purchase-orders[/new|/from-so|/:id]` and `/scm/po-amendments` sit behind `<ScmGuard area="scm.procurement.po">`.
- Frontend write gate `canOperatePurchaseOrders(can, pageAccess)` (`auth/salesAccess.ts`, mirrors the area guard): phone `+` (`mayCreatePurchaseDoc`), phone add line (`mayAddLine`), line import, photo controls, convert target.
- PO amendments: `scm.po_amendment.create` (raise), `scm.po_amendment.approve` (approve, reject; withdraw = requester or approver).
- Line import preview AND apply are POSTs, so both need `edit`.
- `POST /:id/send-to-supplier` also requires the `purchase_order` email channel enabled (fails closed).
- The attached PDF is rendered in the browser and refused above 5 MB. `purchaseOrderPdfForEmail` (`frontend/src/vendor/scm/lib/purchase-order-pdf.ts`) re-renders a PDF that is too big with 800 px photos, then with no photos, and the "Sent to supplier" notice says which (`po-email-photos.ts`).
- PO chasing list `GET /api/scm/outstanding/po-lines` is behind `scm.finance.outstanding` and is cross-company (`scopeToAllowedCompanies`).

## Rules that must not break

Locks and required fields
- Any non-cancelled GRN on the PO -> header PATCH, line add/edit/delete and cancel all 409 (`poHasDownstream`, `lib/downstream-lock.ts`); convert-to-GRN stays allowed. Same rule AutoCount applies to transferred documents.
- Header `PATCH /:id` requires `expectedUpdatedAt` = the `updated_at` the editor loaded (`lib/po-version.ts`): missing -> 428 `po_version_required`, stale -> 409 `po_version_conflict`, nothing written. The desktop Save sends it first, before any line write; with no header change it sends the token alone, which bumps `updated_at` without an audit row or AutoCount edit. The token is compared in code; the database half is `purchase_orders.version` (mig `20261110T2000`, the SO's 0153 shape): the PATCH claims `version + 1 WHERE version = loaded` before its first write and writes the header under that claim, so of two Saves landing together exactly one goes through and the other gets the same 409 `po_version_conflict`. Only this PATCH bumps `version`; every other PO writer bumps `updated_at`, which is why the client token stays `updated_at`.
- A GRN belongs to a PO by its header `purchase_order_id` OR by any of its lines (`grn_items.purchase_order_item_id`): a receipt converted from several POs names only the first in its header. The lock (`poHasDownstream`), the detail's `has_children` and `GET /:id/linked` all read both (`lib/po-grn-links.ts`), as the list's `stampPoListGrns` already did. A failed read locks.
- UI lock `purchaseOrderLinesLocked` (`vendor/scm/lib/line-add-lock.ts`): editable only in DRAFT / SUBMITTED / PARTIALLY_RECEIVED with no children; used by desktop editor and phone — never inline a copy.
- `POST /bulk-supplier-date` never overwrites a filled Supplier Date 2-4 (`pickSupplierDateSlot`); `slot: 'next'` takes each PO's first empty slot. The header PATCH is the correction path; line import and delivery-sheet sync are not gated.
- The list's bulk actions (Supplier date, Print all, To Goods Receipt) act on the ticked rows the table SHOWS (`tickedRows` = visible rows that are ticked); a new search, status tab or server filter clears the ticks. The list's Item Code line column shows the supplier SKU, else our item code (the line import ignores that column).
- Create requires `supplierId` and `purchaseLocationId` (400); `expectedAt` blank defaults to today (MYT).
- New PO (desktop, PC Order, phone): picking a SKU while Supplier is empty adopts its only supplier, else its one ACTIVE main supplier (`default-supplier-binding.ts`); several or no main suppliers leaves the choice to the buyer, and a chosen supplier is never replaced.
- No PO may reach SUBMITTED (confirm, reopen) while header `purchase_location_id` is blank and any line lacks `warehouse_id`.
- Send-to-supplier refused for DRAFT and CANCELLED (`poSendRefusalForStatus`); re-send is allowed, with a 60 s double-click window.
- Send-to-supplier goes To = supplier Email, Cc = Email 2 / Email 3 (valid only, once each; Email blank -> first valid of the others is To); an invalid main Email refuses. Rule: `shared/supplier-emails.ts`, mirrored in the frontend.
- Send-to-supplier sets Reply-To to the user who pressed Send (`poReplyTo` in `scm/lib/po-email.ts`), so a supplier's reply goes to that purchaser, not the shared no-reply sender. No valid address on the user: the default Reply-To (`EMAIL_REPLY_TO`) applies. The PO stores no purchaser of its own.
- The email subject, body and attachment name carry the printed revision mark (`PO-2607-021_R1`, `poEmailDocNo` in `scm/lib/po-email.ts`, same rule as the PDF's `poDisplayNumber`); the audit row keeps the underlying `po_number`.
- A combined PO print numbers each PO's own pages, header and footer (`finalizePoPdf`). Every PDF the app builds is compressed (`PDF_COMPRESS`, `frontend/src/vendor/scm/lib/pdf-options.ts`).
- A GRN may not receive against a held PO: receive gates read the ROW via `isReceivablePo` (status + `on_hold`), never status alone.

Linking PO lines to SO lines
- A line sourced from an SO in `DRAFT / CANCELLED / ON_HOLD / CLOSED` is refused (`SO_UNORDERABLE_STATUSES`); must stay equal to `SO_UNDELIVERABLE_STATUSES` (pinned by `backend/tests/duplicatedDecisionPins.test.ts`).
- `soLinkTargetRefusal` on POST /, add-line, line PATCH and allocations: SO line in the ACTIVE company (404 `so_line_not_found`), not cancelled (409 `so_line_cancelled`), its SO not CANCELLED / CLOSED (409 `so_header_closed`), same `item_code` (409 `so_link_material_mismatch`), same category when either side is hard-bound (409 `so_link_category_mismatch`). Allocations also require same spec (409 `so_link_spec_mismatch`).
- Over-convert cap: a bound line is capped at SO `qty - po_qty_picked` -> 409 `qty_exceeds_remaining` unless `confirmOverConvert: true`; an edit on the same SO line credits its own stored qty back, a rebind does not.
- Line PATCH `soItemId`: absent key keeps the link, explicit null/'' unbinds (stock PO stays valid); old and new SO lines are both recounted.
- `recomputeSoPicked` re-sums qty per `so_item_id`; excludes `from_mrp` lines and CANCELLED / DRAFT POs; best-effort (never fails the write).
- Hard-bound lines (`isHardBoundLine`: sofa, bedframe, `fabric_accessory`, mattress code ending `(SP)`) in company 1: cap uses `boundAwarePicked` (`lib/bound-line-ordered.ts`); unlinking refused 409 `hard_bound_unlink_refused`; splitting refused 409 `hard_bound_line_not_splittable`.
- Never feed the stored `so_item_id` link into new execution paths (DO binding, coverage precedence); it is provenance.

Line identity, variants, order
- `item_group` is the SKU's (`mfg_products.category`, company-scoped) on create, add-line, both convert arms (`poConvertLineRow` takes the resolved group as a required arg), line PATCH (`editedLineGroup`) and PO amendment; caller value only for uncatalogued codes. It decides the stock bucket (`computeVariantKey`) and hard-binding.
- `description2` is server-owned: rebuilt from `buildVariantSummary` only when `item_group` or `variants` change (`lib/po-line-description2.ts`).
- Line PATCH (and a PO amendment submit with `newVariants`) that moves the spec (item code + canonical variant key) while a linked live SO line (`so_item_id` or a slice, same company) would then differ: 409 `linked_so_variant_differs` with the lines until the body carries `linkedSoDecision: 'amend' | 'keep'`. `amend` never writes the SO: before the PO write it raises an ordinary SO amendment per SO (`submitSoAmendment`, approval + re-price at apply), refuses the whole save (409 `linked_so_amendment_failed`) if one cannot be raised, withdraws them if the PO write fails, and answers `linkedSoAmendments`. Raising needs Sales Orders at edit (the SO mount's area guard is re-run). Refused (409 `linked_so_not_updatable`) when a line is on a DO/SI, a sofa combo, a different product, or a read-only SO. Desktop dialog `LinkedSoChoiceDialog`; `lib/linked-doc-spec.ts`, `routes/linked-so-amendments.ts`.
- Categories that show the variant editor on PO/PC forms are defined once in `vendor/scm/lib/variant-editor-groups.ts` (`showsVariantEditor`).
- `variants` jsonb has several writers: always MERGE owned keys, never rebuild the object.
- `line_no` is 1-based dense and MIRRORS the SO line order; set at write time on all six write paths via `lib/po-line-order.ts` (pinned by `backend/tests/poLineOrderWiring.test.ts`); reads order `line_no NULLS FIRST, created_at, id`; display never re-derives it; the PDF sorts table and photo block from the same stored order.
- `POST /from-sos` buckets per `po-grouping.ts` `groupKeyFor`, key always starts (warehouse, supplier). PER-SO: each (SO, category) own PO. COMBINE: sofa per SO with that SO's accessories riding on it (`sofaSoDocNos`); bedframe per SO either way; mattress per supplier within a Monday-anchored 7-day delivery window; standalone accessory merges across SOs; `fabric_accessory` keyed as sofa.
- `POST /from-sos` with `fromMrp` skips the per-line qty cap on a pooled line, so the duplicate guard is plan freshness instead: `planAsOf` older than a live PO line on a picked SO line -> 409 `mrp_plan_stale` (see `docs/modules/mrp.md`). A 201 that created POs defers an MRP snapshot refresh (`deferMrpSnapshotRefresh`, as cancel and reopen do).

Allocations (`scm.purchase_order_item_allocations`)
- Slices `(seq, qty, so_item_id | NULL=stock)`; positive integer qty, SUM <= line qty (409 `allocation_exceeds_line_qty`, DB triggers are the concurrency backstop); line qty cannot shrink below allocated (409 `line_qty_below_allocated`); seq resequenced dense on delete.
- Attribution only — no stock, money or quota; allowed on received POs, refused on CANCELLED. Cancelling the SO releases its slices to STOCK; Assigned SO never names a CANCELLED / CLOSED SO. When present, coverage reads the slices instead of the line's `so_item_id` (never both). PO detail Allocations column: a slice naming a CANCELLED / CLOSED SO reads STOCK (`liveSoDocNos`); a line with no slices shows where its goods are now (`PoLineWhereNowChip`: the Assigned SO, else `STOCK (<warehouse>)` from the coverage `onShelf`), never the `so_item_id` SO.

Money
- `line_total_sen = max(0, qty * unit_price_sen - discount_sen)`; header `subtotal_sen = total_sen = SUM(line_total_sen)`. Any repair writes discount, line total and header together.
- Currency `MYR | RMB | CNY | USD | SGD`; the PO has no exchange rate — FX to MYR happens at the GRN.
- Line PATCH stores prices as sent; spec-edit re-pricing (`computeMfgPoUnitCost`) runs in the browser (`PurchaseOrderDetail.tsx`).
- A PO prices from the flat `supplier_material_bindings` cost. A scheduled supplier price (`supplier_binding_price_history`, `applied_at IS NULL`) is copied onto it on its date by `applyDueSupplierPrices` (00:05 MYT cron, or at once when dated today or earlier), which then re-derives the product cost when auto-derive is on.
- One binding per supplier per item, per company: `POST /suppliers/:id/bindings` and a PATCH that moves a binding onto another item answer 409 `duplicate_binding` (with the existing `bindingId`); the batch create skips it. Since `20261110T0400_scm_supplier_binding_one_per_item.sql` the database refuses it too (unique index `supplier_material_bindings_one_per_item_uq` on company, supplier, material kind, item code); `supplier-binding-duplicates-check.yml` (read-only) counts duplicate groups and `repair-supplier-binding-duplicates.mjs` (plan/apply via `run-script.yml`) removed the one production pair on 2026-11-09.
- Supplier cost never leaks to sales: `loadSupplierSofaCombos` excludes `supplier_id IS NULL` rows; `/sofa-combos` is not openRead.

Company scope
- Every read/write is scoped to the active company; SO-line reads used for binding must carry the company predicate (service role bypasses RLS).
- Inside `/api/scm/*`, `user.id` is the scm.staff UUID; use `houzsUser.id` for the public bigint.

AutoCount
- Every PO write queues AutoCount: create/confirm `enqueuePoCreate`, edits `queueAcPoEdit`, cancel `enqueueCancel`. DRAFT is not sent.
- Lines inserted by `POST /:id/items` and `POST /:id/convert-from-so` are passed as `newLineIds` (sent `IsNewLine` -> `AddDetail`); any other keyless line refuses the whole document; a removed line goes as a retirement (Qty 0); a new line with no warehouse uses the PO's.
- `linked_ac_dtlkey` is indexed, never unique (one AutoCount sofa line = one ERP row per compartment). A wrong key is worse than NULL (edits append instead of editing).
- `POST /`, `POST /from-sos` (per created PO) and confirm return `acNotSent: SaveProblem[]` when the composer refuses; the save is never blocked. `noteReadFailure` and `acNotSentProblems` must list the same error classes (pinned in `ac-preflight.test.ts`).
- Supplier delivery dates go as header UDFs `EDate / EDate2 / EDate3` from `supplier_delivery_date_2/3/4`; a blank slot is omitted (clearing in ERP never clears the book); per-line slots are not sent.
- Line `notes` never reach AutoCount (not in `PO_ITEM_COLS`); header `notes` -> Description.

Photos (`purchase_order_items.photo_urls`, text[] NOT NULL default '{}')
- Every SO -> PO path copies the SO line's KEYS (same R2 objects), derived server-side from `so_item_id` — never trust a client array.
- `po-items/...` keys are PO-owned (upload/delete on PO); carried `so-items/...` keys are read-only on the PO (403 `carried_photo_readonly`). Upload refused on a CANCELLED PO; an unsaved line has no key path.
- Read: `/signed` first, falling back to `{ mode: 'proxy' }`; the proxy needs the auth header, so fetch as blob -> object URL, never `<img src>`. Photos are per line, never deduplicated across a PO.

Desktop / mobile parity (change both)
- List columns: `PurchaseOrdersListV2.tsx` <-> `MobileModuleList.tsx` `MODULE_CONFIGS["mfg-purchase-orders"]` (+ `SERVER_PAGINATED`).
- Detail and status actions: `PurchaseOrderDetailV2.tsx` / `PurchaseOrderDetail.tsx` <-> `MobileModuleDetail.tsx`.
- Create: `PurchaseOrderNew.tsx` <-> `MobilePurchaseDocNew.tsx` (`kind = "po"`, same `useCreatePurchaseOrder`); SO -> PO: `PurchaseOrderFromSo.tsx` <-> `MobileConvertWizard.tsx` (`target = "po"`).
- Add line: editor add row <-> `MobileAddLine.tsx`, same hook and body.
- Cache: mutation hooks in `suppliers-queries.ts` <-> `mobile/sharedInvalidate.ts` (maps to `mfg-purchase-orders`, `-paged`, `mfg-purchase-order-detail`).
- Phone gaps (known, not parity): no option editor, no supplier price auto-fill (the supplier itself is filled), MYR only, sofa/bedframe lines save as DRAFT only; no per-line editor, SO-link picker or allocation editor (chips display-only); no photos, import, export or chasing list.

Line import (`/line-import/preview`, `/line-import/apply`)
- Editable fields only: Delivery Date (line), Estimate Delivery Date 1/2/3 (PO-level -> `supplier_delivery_date_2/3/4` + every line), Item Description 2, Remarks (`notes`). Qty, price, item never change by import.
- Rows matched by Line ID, Doc No must be the line's PO (number or `_R<n>`); absent column = unchanged; blank cell = value.
- Refusals: `unknown_line, other_company, po_cancelled, po_received, po_locked, invalid_value, doc_no_mismatch, duplicate_line`; rows of one PO disagreeing on an edited estimate date refuse that PO's estimate change.
- Apply is one transaction; any drift since preview -> 409 `import_conflict`, nothing written; audit pre-flight 409 `audit_trail_unavailable`; max 500 line / 200 PO changes.
- One `enqueueEdit` per PO, only when a delivery or estimate date moved; a Description 2 change alone is not pushed.
- Column mapping is mirrored `backend/src/scm/lib/po-line-import.ts` = `frontend/src/vendor/scm/lib/po-line-import.ts`; labels from `po-line-export-columns.ts` (also mirrored) are the import contract.

Export and print
- One toolbar Export via `GET /export/rows`: every PO the list filters match, one row per line, visible columns only, money in ringgit (never sen); stops at 20,000 orders with `truncated: true`, which the page refuses to write.
- `purchase-order-pdf.ts` is the only PO print generator; it fetches sofa compartment art itself. Print all goes through `PrintPreviewBatchModal`.
- Sofa layout seat size (owner 2026-12-17, `sofa-seat-size.ts`): each drawing carries "Seat size 24" (60 cm)" above it and a Seat size table beside it (module = inch = cm), at 1" = 2.5 cm. It reads the line's `seatSize` / `seatHeight` / `depth`, else the POS summary; a sofa whose lines carry none prints no seat size (the drawing's own 24" default is never printed).
- Sofa layout for a geometry-less (backend / mobile) sofa: `buildDefaultSofaCells` (`vendor/shared/sofa-build.ts`) counts each line's qty as pieces and TURNS the run at a CNR (2026-09-28): one CNR = an L (longer run along the back), two = a U with side legs coming forward toward the TV. Line order is the walking order, left leg front → back row → right leg front; two adjacent CNRs (an old "CNR x2") fall back to end piece = leg. Before that, `splitBackendSofa` (`vendor/scm/lib/sofa-walk-order.ts`, owner 2026-10-03) makes each both-arms piece (1S/2S/3S) a sofa of its own and walks the one LHF piece first and the one RHF piece last; the PO table rows follow the same order. With two or more LHF or RHF pieces the stored order is kept. A sofa with any turned piece draws the schematic throughout (`sofa-layout-pdf.ts`), because the compartment art is unrotated.
- Right-click Print chain: no entry for an `assigned_sos` item with `source: 'mrp'` or a bare-string GRN chip.

## Gotchas

- PO hooks live in `vendor/scm/lib/suppliers-queries.ts`, not a purchase-order-queries file.
- The desktop list key `mfg-purchase-orders-paged` is not localStorage-persisted — a cold open really loads.
- `GET /` without `?page` is the legacy path capped at 500 rows (still used by `GrnNew.tsx`); do not build new pickers on it.
- List search `q` covers `po_number`, `notes`, the SO reference and line `item_code`, not supplier name; the SO-reference and item-code matches share a cap of 60 POs (URL budget); item-code matches keep the newest.
- A status count that cannot be read must return 500 `status_counts_failed`, never 0.
- Assigned SO / Delivered columns arrive later from `GET /list-mrp-enrichment`; while loading show WORKING… / NOT LOADED, never `STOCK` or a dash.
- Assigned SO is where the goods are now, per SKU, from ONE resolver (`resolvePoSoCoveragePerSkuForPos`, po-so-coverage.ts; list, drill, GRN/PI lists, mobile): units shipped on a non-cancelled DO (that DO's SO, newest first, with qty) > units on the shelf pinned by a live READY line (`allocated_batch_no` = PO number) > open qty: MRP's answer, else the live bought-for SO > STOCK. A received, unreserved unit never falls back to the bought-for SO. Never a CANCELLED SO; CLOSED only for already-shipped units. The batch trace is `lib/po-goods-trace.ts`; the Relationship Map draws the same trace as PO ▶ DO `shipped` and PO ▶ SO `reserved` edges. SO Doc No. is the SO the line was converted from. The "PO already generated" prompt (409 `so_has_po`) asks for every line in company 1, but in 2990 only for bedframe, sofa, dining and mattress codes ending `(SP)`/`(SK)` (`asksDuplicatePo`). It names, per PO, the SO MRP gives it to now (`so-has-po-assignments.ts`); the PO map leads with the SO holding the goods (shipped / held), then MRP's SO, and names the raise-link SO as reference.
- `/outstanding-so-items` shows only lines with pooled MRP shortage > 0; a line MRP did not plan reads the same as a covered one. A DRAFT SO is never convertible — confirm it first.
- Do not write `ON_HOLD` to status or re-derive status in a way that erases a hold; the hold is the marker columns.
- SO-drift compare must strip `DISPLAY_ONLY_VARIANT_KEYS` (`fabricSupplierCode`, `fabricSupplierCodeOf`) from both sides; add any new read-side stamp there the same day.
- `fabricSupplierCode` prints only when `fabricSupplierCodeOf` equals the line's current fabric code; stamp it with `withFabricSupplierCode`, never by hand.
- Do not pass `sofaPhotos` from new print callers; `po-print-paths-draw-the-sofa.test.ts` counts callers. Generated PDF strings stay English-only.
- Sofa piece ordering (LHF first, RHF last) is applied when lines are created (`orderSofaCellsForNewLines`), never at display time — that would re-sequence old orders.
- `PoLineCard` is shared with PI/PC pages: its Remarks box is opt-in (`showRemarks`) and only safe when the parent sends `notes` in both add and update payloads; photos come through a render slot, never an own uploader.
- Special Order panel on a PO has an empty add-on pool by design; carried picks render read-only "from the Sales Order", never "retired".
- A migrated line's special add-ons go to `variants.specialsRecorded`, not `variants.specials` (the latter reprices on next spec edit).
- Never read a foreign-currency total gap as a discount; PO repairs refuse non-MYR documents and a snapshot with no currency columns. Do not seed a `scm.currencies` CNY row at rate 1.
- A repair over migrated POs must walk what the ERP holds (`linked_ac_docno`), not only the still-outstanding AutoCount scope.
- A link repair does not recompute readiness: run Recompute SO stock allocation, then Recompute SO po_qty_picked.
- Any writer of `so_item_id` (incl. delta sync) must check both rows' item codes match before binding; never stamp an inferred/FIFO guess into `so_item_id` — use allocation slices.
- Houzs SO cancel (whole order or one line): a not-yet-received PO line (open PO, received 0) of the cancelled line moves to the earliest-delivery live line with the same item, non-blank spec and warehouse and no live PO (`lib/relink-cancelled-po.ts`); a sofa only as a whole set; a slice moves by its `so_item_id`. Logged in the PO history. No match: unchanged, free stock on receipt. 2990 never.
- Do not key sofa repair tools on the purchase row's `item_group`; `{model}-1S` is both a placeholder and a real one-seater.
- The sofa batch guard (`sofa-batch-guard.ts`) is never relaxed to make a document pass.
- History drawer is keyed on the header UUID; passing the doc number returns an empty history that looks real.
- `PurchaseOrderFromSo.tsx` does not yet surface `acNotSent`; `PurchaseOrderNew.tsx` does, before navigating.
- "migration NNNN" in code comments may be 2990-repo numbering; check the filename.

## Where the code is

Backend
- `backend/src/scm/routes/mfg-purchase-orders.ts` — main router (list, detail, create, from-sos, convert-from-so, line CRUD, allocations, bulk supplier date, confirm, send, cancel, reopen, hold mount).
- `backend/src/scm/routes/mfg-purchase-orders-list-enrichment.ts`, `purchase-order-exports.ts`, `po-line-import.ts`, `purchase-order-item-photos.ts`, `po-gates.ts`, `po-amendments.ts`, `document-hold-routes.ts`, `document-cancel-routes.ts`, `outstanding.ts`.
- `backend/src/scm/index.ts` — mounts and guards (`cancelApprovalGuard`, `scmAreaGuard`); `backend/src/scm/middleware/area-guard.ts`.
- `backend/src/scm/lib/`: `po-status-buckets.ts`, `po-list-read.ts`, `po-grouping.ts`, `po-convert-line.ts`, `po-line-order.ts`, `po-line-description2.ts`, `po-line-rederive.ts`, `po-revision.ts`, `so-revision.ts`, `po-allocations.ts`, `hard-bound-po-line.ts`, `bound-line-ordered.ts`, `so-stock-allocation.ts`, `downstream-lock.ts`, `source-document-gates.ts`, `so-po-drift.ts`, `po-supplier-date-cascade.ts`, `po-line-export.ts`, `po-line-export-columns.ts`, `po-line-import.ts`, `po-line-import-classify.ts`, `po-email.ts`, `ac-preflight.ts`, `autocount-outbox.ts`, `photoProxyFallback.ts`, `dropship-batch.ts`, `do-live-allocator.ts`, `sku-category.ts`.
- `backend/src/services/autocount-po-supplier-dates.ts` — supplier date UDFs.
- `backend/src/db/migrations-pg/20260912T1000_scm_po_outstanding_lines_view.sql` — `scm.v_po_outstanding_lines`.

Frontend
- `frontend/src/pages/scm-v2/PurchaseOrdersListV2.tsx`, `PurchaseOrderDetailV2.tsx` (read), `PurchaseOrderDetail.tsx` (edit), `PurchaseOrderNew.tsx`, `PurchaseOrderFromSo.tsx`, `po-list-line-columns.tsx`, `Outstanding.tsx` (PO Chasing tab).
- `frontend/src/components/scm-v2/PoLineAllocationsModal.tsx`, `PoLineImportModal.tsx`.
- `frontend/src/vendor/scm/lib/suppliers-queries.ts` (hooks), `purchase-order-pdf.ts`, `pdf-item-photos.ts`, `po-status.ts`, `line-add-lock.ts`, `variant-editor-groups.ts`, `po-line-import.ts`, `po-line-export-columns.ts`, `po-list-export.ts`, `warehouse-label.ts`, `ac-not-sent.tsx`.
- `frontend/src/auth/salesAccess.ts` (`canOperatePurchaseOrders`).
- Mobile: `frontend/src/mobile/MobileModuleList.tsx`, `MobileModuleDetail.tsx`, `MobilePurchaseDocNew.tsx`, `mobile-purchase-doc.ts`, `MobileConvertWizard.tsx`, `MobileAddLine.tsx`, `mobile-add-line.ts`, `sharedInvalidate.ts`, `MobileApp.tsx`.

Endpoints: see `docs/generated/route-capability-matrix.csv`.
