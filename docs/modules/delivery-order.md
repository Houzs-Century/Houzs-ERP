# Delivery Order

The sell-side document that takes goods out of stock: raised from Sales Order lines (SO → DO → SI; Delivery Return is the reversal branch), tracked through loading, transit and delivery, and printed as the paper that travels with the lorry.
Office and operations staff work it on desktop and phone; storekeepers and drivers move it by scanning the printed QR (no login) or through Mobile POD; sales staff may view and print DOs raised from their own orders.
Money is integer sen; dates are stored UTC and shown DD/MM/YYYY.

## Statuses and flow

- Enum `scm.do_status`, declared once in `backend/src/scm/shared/do-shipped-states.ts` (vendored twin in `frontend/src/vendor/shared/`): DRAFT, LOADED, DISPATCHED, IN_TRANSIT, SIGNED, DELIVERED, INVOICED, CANCELLED.
- Screen words: LOADED reads **Confirmed**, DISPATCHED reads **Loaded** (goods on the lorry), SIGNED folds into Delivered permanently, INVOICED is written by nothing.
- Create with `asDraft: true` → DRAFT: no stock, and no short-stock or Item Not Ready question (both wait for Confirm; owner 2026-11-18: open the DO before the goods arrive, the lorry delivers on the draft, the office confirms after the GR). A DRAFT does not reserve SO remaining: two drafts may cover one line and the second Confirm answers 409 `over_delivery`. Any other create — including `POST /from-sos` with `asDraft` omitted — is born LOADED: stock OUT, SO delivered quantities synced, customer email sent. `body.status` is ignored on create.
- DRAFT → LOADED (Confirm: office button, row menu, phone, scan) writes the inventory OUT. The OUT fires on the first entry into any `DO_SHIPPED_STATES` member (LOADED … INVOICED) and never again.
- LOADED → DISPATCHED → IN_TRANSIT → DELIVERED record progress only, no stock. Moved by the QR scan ladder (one rung per scan), the list row menu (Mark Loaded / Mark In Transit / Mark Delivered, only on stock-out states), the phone action bar (Confirm Loaded, Mark In Transit), and Mobile POD (DELIVERED with signature / photo / GPS).
- Nothing writes SIGNED (the scan ladder's type forbids it); there is no Mark signed or Mark Invoiced control.
- CANCELLED: offered on any status but CANCELLED / INVOICED, needs a reason, reverses the stock, refused while a live SI or DR exists; final — every transition out refuses `do_cancelled_final`; re-deliver with a new DO. Cancelling an already-cancelled DO more than 60 s after its last write re-runs the idempotent stock reversal (`cancelReversalRetryDue`), so a cancel whose stock return failed can be retried through the API; inside 60 s it is a double press and only echoes. No screen offers Cancel on a cancelled DO yet.
- Every non-cancel status write is compare-and-set on the status the guards read (`.eq('status', prevStatus)`); a status that changed in between answers 409 `status_changed`, so a late Delivered can never revive a cancelled DO.
- The status PATCH refuses stock-out → DRAFT (`illegal_status_transition`); DISPATCHED → LOADED is allowed. Revert (`POST /:id/revert`, reason required) is the only way from LOADED back to DRAFT and returns the stock; refused with a live SI or DR.
- A delivered DO (SIGNED / DELIVERED / INVOICED, `doHasArrived`) never moves back through the status PATCH (409 `use_revert`), and the list menu offers it no status mark. Undo delivered (`POST /:id/revert` with `toStatus: DISPATCHED`, reason required, SIGNED / DELIVERED only) is the one way back: one step to DISPATCHED, no stock or AutoCount effect, `delivered_at` / `signed_at` / `customer_delivered_date` cleared, the POD set (signature, photos, GPS, run times) copied into `scm.delivery_order_pod_attempts` (mig `20261110T1800`) and cleared off the order so the real POD starts empty (copy first, refused 500 `archive_failed` when it fails; dropped again if the flip loses its race; no R2 object is deleted), and the SO steps DELIVERED → SHIPPED when no other live DO of it is delivered (`so-undeliver-sync.ts`; the daily sweep may deliver it again by its date rule). Refused with a live SI or DR, or a reported delivery issue (`scm.delivery_issues`; 409 `delivery_issue_reported`, 503 when unreadable).
- A flip to DELIVERED through the status PATCH (driver POD or office) stamps `customer_delivered_date` — the planning board's Delivered date — with today's MYT day when it is empty; a day already typed on the board is kept.
- Delivery to invoice (per-company switch, off until its start day): the driver's Delivered needs a photo, and a Problem leaves the DO undelivered until Operation counts it delivered, opens a service case or reschedules it; see `docs/modules/delivery-invoice-flow.md`.
- Hold is a marker (`on_hold`, `hold_reason`, `held_at`, `held_by`; `PATCH /:id/hold`), never a status: the DO keeps its stage, shows a Hold chip and appears in the overlapping On Hold tab.
- Counts as delivered and as invoiceable: every status except DRAFT and CANCELLED (`doCountsAsDelivered`, `DO_NOT_INVOICEABLE_STATES`). Owner rule: never block invoicing a Confirmed (LOADED) delivery.
- List tabs: one per status from `DO_STATUS_BUCKETS` (`backend/src/scm/lib/do-status-buckets.ts`) plus On Hold. KPI "On the road" = DISPATCHED + IN_TRANSIT; "Delivered" = DELIVERED + INVOICED.
- `delivery_substatus` is a separate whitelisted column (Pending Pickup, Done Shipout, Arrives EM Warehouse, Done Delivered, Confirm, House Not Ready, Request Hold), not the lifecycle.
- An SO may raise a DO unless its status is in `SO_UNDELIVERABLE_STATUSES` (DRAFT, CANCELLED, ON_HOLD, CLOSED) or it is held (`soCanRaiseDo(status, onHold)`). Keep it a deny-list: every forward status is deliverable because orders ship in batches.
- Item Not Ready (BUG-59): create (`POST /` and `/from-sos`, not a draft) and Confirm (`lib/do-confirm-preflight.ts`) answer 409 `items_not_ready` when a linked non-service SO line's stored stock verdict is not READY (`do-not-ready-lines.ts`); the client asks once and replays with `confirmNotReady`. A warning, never a block; a failed read flags nothing. The from-SO picker shows a Stock column and pre-ticks only READY lines (desktop and phone); a not-READY line stays tickable by hand and the desktop picker says so (HC-0102).

## Permissions

- Area `scm.sales.delivery` on `/delivery-orders-mfg/*`, reads inheriting from `scm.sales.orders`: sales staff see DOs of their own / downline SOs (`resolveSalesScopeIds`); `scm.so.view_all` or a director sees all; writes need `scm.sales.delivery` edit.
- `canOperateDeliveryOrders` (`frontend/src/auth/salesAccess.ts`) gates operate controls on desktop and phone alike; sales staff get view + Print; controls they cannot use are absent, not disabled.
- `scm.do.load` (position capability) — reach `PATCH /:id/status` → LOADED without delivery edit.
- `scm.do.dispatch` — → DISPATCHED and the POD chain (IN_TRANSIT / SIGNED / DELIVERED). A driver let in this way completes only a DO already shipped and assigned to their own crew (`not_your_job`); any other target is 403 `capability_required`.
- `scm.do.revert` — the revert route, Undo delivered included; the handler re-checks the capability (`*` passes). The detail page shows the button (`canRevertDelivery`); the phone has no revert control.
- Finance visibility (`canViewScmFinance`) — without it `DO_FINANCE_KEYS` (cost, margin, per-category subtotals) are stripped from list and detail; `local_total_sen` stays visible.
- `scm.warehouse.inventory` — the Loading List (`GET /api/scm/loading-list`), read-only.
- `/api/public/do-scan/*` has no login: the token printed on the paper is the credential.
- Endpoints: see `docs/generated/route-capability-matrix.csv`.

## Rules that must not break

Stock
- The OUT is written once per DO: `deductInventoryForDo` existence check plus unique `uq_inv_mov_do_source_v2` (source_doc_type, source_doc_id, item_code, variant_key, COALESCE(correction_seq, 0)).
- `DO_SHIP_MODE=atomic` (default): the first ship (Confirm DRAFT → shipped, and create-as-confirmed) writes the status, the OUT rows and the rack STOCK_OUT in ONE transaction (`shipDoAtomically`, `lib/stock-post-tx.ts`); any failure rolls all back, 503 "Nothing was shipped" (a create goes back to DRAFT). Cost restamp, SO allocation, shipped-from stamp run after commit. `two-step` = old path, rollback switch only.
- On create, the deduction, SO sync and email are gated on `body.asDraft`, never on the status literal.
- Request-sourced lines get `item_group` rewritten to the SKU's `mfg_products.category` (company-scoped) by `resolveItemGroups`, once, before the stock check, commitment planning and insert; later OUT and resync read the stored group.
- Variant-tracked companies only (`lib/binding-mode.ts`; not company 1, which binds lines to their PO): an SO-linked line's spec (`VARIANT_SPEC_FIELDS`) is copied from the SO line on the server on create, add-line and unshipped line PATCH (`lib/do-so-spec.ts`), and the stock key's category comes from the SKU.
- One physical spec = one bucket, every company (`canonicalBucketCompany`): stock writers (GRN, DO, DR, PR, consignment, adjustment increases) go through `lib/stock-bucket-key.ts`, which keeps `computeVariantKey` but writes a canonically equal stocked bucket's own string (`canonicalVariantKey`: `legheight=default` absent, derived `totalheight` ignored when divan/leg/gap set); partial reversals and resyncs use the document's own stored key. Company 1: the key string only; hard binding (`batch_no` / `allocated_batch_no`) still decides whose goods they are, and the allocator / MRP still compare its keys exactly.
- A shipped DO line's product and spec (item code, variant key: fabric, size, heights, specials) are locked: the line PATCH answers 409 `spec_locked_after_ship` (`shared/do-spec-lock.ts`, mirrored to the frontend) and the edit form disables those fields, says why and never sends them; qty, price, remark and dates stay editable. To change a spec: Delivery Return, then a new line or DO.
- Edit-after-ship resync writes correction rows (`correction_seq`) that stay `source_doc_type = 'DO'`; a quantity reduction or spec change returns units newest-first to the lots that paid (`fn_return_do_units_at_cost` via `lib/do-resync-return.ts`, names pinned by `doResyncReturnContract.test.ts`); a failed return writes no delta and audits `RECOUNT_FAILED`, never a new lot. A DO-sourced lot (pre-2026-11-10) traces to the lot its DO consumed; a line short in its own bucket takes the PO of the DO's same-item bucket no line holds. Never retag these rows ADJUSTMENT — cancelling an edited DO would silently do nothing.
- Cancel reverses through `scm.fn_reverse_do_out` (original lots and cost, consumptions deleted), falling back to `buildDoReversalRows`; racks return via `returnDoRacksOnCancel`.
- Ship-from warehouse per line: linked SO line's `warehouse_id` → DO header `warehouse_id` → default; a line resolving to none is skipped, never guessed. The branch is a header fact; never add a per-line location.
- Rack stock-out reads and writes always carry the order's company predicate.
- Racks are matched on item code AND variant (`canonicalVariantKey`): stock-out takes the same variant first, then rows with no recorded variant, never another variant; a blank variant takes only blank rows (`pickRackPlacements`). The worked-out Rack falls back, after the PO trace, to ONE suggested rack: the oldest non-GRN placement of the same variant in the ship-from warehouse (`suggestedRack`, `do-line-racks.ts`), shown as "Rack (suggested)" on screen and "(suggested)" on the printed DO and packing list. Never a list of every rack holding the code (BUG-102).
- Source PO and Rack are locked per goods line at the first ship (`delivery_order_items.shipped_from`, write-once; `scm/lib/do-shipped-from-stamp.ts`, rule in `backend/scripts/lib/do-shipped-from.mjs`): the PO(s) of the lots consumed and the rack(s) left, with qty. Only a COMPLETE line locks: a rack and a PO (or stock-adjustment lot) known for the full line qty; any other line stays NULL (never partly locked) and is retried at the ship, the resync and nightly (`scm/lib/do-shipped-from-retry.ts`, cron `5 16`, confirmed DOs of the last 180 days, 15 DOs per company per night). A line that left no dispatch rack takes the rack(s) its PO's POSTED GRN line recorded in the ship-from warehouse (split rows, else `rack_id`), oldest GRN first, capped at the line qty; each rack entry carries `via: 'dispatch' | 'grn'`, and a PO whose GRN recorded no rack gives no rack (the line stays open). A trigger freezes it except the appended `returns` list (revert / cancel note it; a re-ship closes the note and re-stamps nothing); a line added after the ship is stamped by the resync. The detail, printed DO, phone and packing list read the stamp first; an unstamped line keeps the worked-out answer marked "worked out" (`*` on paper). Older DOs: `backend/scripts/stamp-do-shipped-from.mjs` (plan first).
- Confirm (DRAFT → LOADED, where the stock leaves) asks the short-stock question against on-hand now (`checkDoStockAvailability`, via `lib/do-confirm-preflight.ts`) → 409 `short_stock`; the shared `authedFetch` prompt replays it with `confirmShortStock: true` ("ship anyway"). Skipped for a drop-ship or migrated-no-stock DO; a failed header or line read is 503 `stock_check_unavailable`. A public QR scan cannot answer either question, so a short or not-ready draft scanned at the dock is refused and the office confirms it.
- Confirm re-checks over-delivery for linked lines (`findOverDeliveredSoItems`) and for unlinked lines whose item the named SO orders (`findOverDeliveredUnlinkedItems`) → 409 `over_delivery`. Create and add-line refuse an unlinked line for an item the header's SO orders (409 `unlinked_so_lines`).
- A line's source SO line must be the same product (`scm/lib/line-link-item-identity.ts`): 409 `link_material_mismatch`; an unreadable source refuses; a failed read is 503 `link_identity_unavailable`; identity is checked before the quantity cap.
- Ship before arrival: a line resolving one live PO through the live allocator (`allocateExpectedBatches`; sofa sets whole, outstanding commitments subtracted) stores `committed_po_batch_no` at write time. The stored PO→SO link binds a company-1 bound line on a live PO (`docs/modules/mrp.md`); for a pooled line it is provenance only (BIND_SHADOW rows). One sofa set binds one PO (`sofa_set_po_split`).
- Stock pre-flight counts by SKU at the warehouse (all spec buckets summed); the OUT and FIFO still key on the full spec. Company 1 hard-bound lines (bedframe, sofa, (SP) mattress) covered by their own received PO are skipped; company 2 pools.
- Cost follows binding (company 1, `isHardBoundLine`): the first ship stamps the OUT `batch_no` = the line's received bound PO when that PO has an open lot in the warehouse under that spec, so FIFO and the PI recost hit that PO's lot. Otherwise it ships on plain FIFO and the OUT `notes` start `Hard-bound cost:` with the reason. Resync / restamp read the batch the OUT carries; they never re-decide (`lib/hard-bound-cost-batch.ts`). Company 2 unchanged.
- No stealing a bound batch (company 1, the five hard-bound categories): a DO OUT's plain-FIFO fallback, and the receipt-time retro-cover of an older short DO, take a lot of a PO batch only beyond what live lines of OTHER sales orders still need from it (not cancelled, order not CANCELLED/CLOSED, qty less delivered). What that leaves short stays uncosted until a free lot arrives. SQL `fn_hard_bound_lot_free_qty` / `fn_consume_fifo_unheld`, mirror `lib/hard-bound-lot-hold.ts`. Company 2 and non-DO OUTs unchanged.
- DO line cards pass `seedSofaLegDefault={false}`: a DO never invents a variant (a phantom bucket ships at cost 0).
- `migrated_no_stock` DOs (AutoCount carry-overs born DELIVERED with no OUT): `resyncInventoryForDo` and `deductInventoryForDo` return without writing.
- `ship_cost_sen` freezes at the first post-ship costing (`freezeShipCost`); `unit_cost_sen`, `line_cost_sen`, `line_margin_sen` restamp live.
- `recomputeTotals` fails closed and never throws (it runs after the line write has committed).
- A drop-ship DO (`is_dropship`) ships before receipt and is netted by the GRN; cancelling that PO is blocked while such an OUT is outstanding.
- An AutoCount mirror GRN (`grns.migrated_no_stock`) writes no IN, so it never nets a drop-ship OUT: the hole stays negative. Find them with `scripts/check-dropship-uncovered-outs.mjs`; fix with `scripts/repair-dropship-holes.mjs` (moves the units from blank stock at the receiving warehouse, else receives at PO cost; KL WAREHOUSE is the Balakong site).

Locks
- A live (non-cancelled) SI or DR locks the header's customer, address, contact and commercial fields, DO date, customer delivery date, notes and salesperson (409 `do_identity_locked`), plus line add / edit and cancel. One rule, `backend/src/scm/shared/do-header-lock.ts`, read by the PATCH, the desktop edit and the phone edit.
- Still editable with an SI or DR: driver and vehicle, delivery-execution fields (time window, arrival, departure, shipout, port ETA, sub-status), `expected_delivery_at`. `doHeaderLockPartition.test.ts` fails a PATCH column in neither list.
- Line delete is checked per line (`doLineConsumedQty`: refused once that line is invoiced or returned), not by the document lock.
- The header PATCH moves the three SO amend fields (`amendDateFromCustomer`, `amendedDeliveryDate`, `amendReason`) onto the parent SO, audited there; the DO has no revision table.
- Only a `do_status` member may be compared against `status`; hold is read `.eq('on_hold', true)`, never the shared held term. A failed status count returns 500, never 0.
- The status PATCH does not read hold: a held DO is blocked only by the list menu, the scan ladder and the public scan.
- A shipped DO keeps its line rows: DB triggers refuse deleting a header that has an OUT and ending a transaction with a shipped DO at zero lines; the SO sync refuses to release a delivered SO while a delivered DO naming it is empty (`RELEASE_REFUSED`).
- Cancel reason (at least 5 characters) is enforced server-side by `cancelApprovalGuard("DO")` on the status route (400 `reason_required`); after a 2xx it writes the CANCEL history row and an EXECUTED `scm.document_cancel_requests` row.

QR scan and paper
- The printed QR encodes `/d/<token>` (10 characters; older 64-hex tokens still resolve). `DO_SCAN_TOKEN_RE` and the basket's `TOKEN_IN_URL` must accept the same set (`public-do-scan-token-shape.test.ts`).
- The next rung is decided on the server by `doScanStep` (shared ladder, vendored twin): forward only, one rung per scan, nothing on a held, cancelled or finished DO; DRAFT → LOADED is never batched.
- The public scan writes through `patchDeliveryOrderStatusHandler` as `SCM_SYSTEM_STAFF_ID` (no second write path); the company comes only from the token's row; responses never carry price, street address, postcode, phone or email.
- A basket holds at most 60 documents (refused, never truncated) and is processed sequentially; batch routes are registered before `/:token`.
- A revoked token (`qr_revoked_at`) answers exactly like an unknown one; a failed read answers 503; reads and advances are rate-limited per IP and per token.
- The scan's DELIVERED captures no signature, photo or GPS, and the screen says so before the press.
- Loading List projections select no `*_sen` column.
- The PDF QR is armed only by an explicit `loadScanId`; the Consignment Note reuses the renderer and never passes one.
- Printed DO (Epson LQ-310 dot-matrix, 2-ply): black ink only, no fills, helvetica at 9pt or more, Letter page, solid rules of at least 0.25mm.
- The printed DO names its ship-from warehouse in DELIVERY DETAILS (`warehouse_name` from the detail GET, code as fallback, row omitted when the DO recorded none; Conts-ERP #717). The name is read by `scm/lib/do-warehouse-labels.ts`, company-scoped.

POD, money, AutoCount
- POD evidence columns are written only when present; Mobile POD sends `signatureData` only after the customer actually drew.
- More photos on a delivered DO: `POST /:id/pod-photos` (scm.sales.delivery edit, active company, SIGNED / DELIVERED / INVOICED only, else 409 `not_delivered`) appends to `pod_photo_keys` and moves nothing. A DP job linked to the DO appends its POD photos the same way; the DELIVERED flip merges its photos after them, never replaces.
- The crew share one stop (owner 2026-11-10). A POD (DELIVERED / SIGNED) on a DO already delivered — the same status again, or any POD by a bypassed driver — is 409 `already_completed` ("already marked delivered at HH:MM", nothing written: no second photo set, delivered time or SO sync). Who delivered is not named: the DO stores no completer. Every non-cancel status write is compare-and-set on the status it read (409 `status_changed`), so two Completes at the same moment file one delivery. The POD accepts the caller's own photos and any crew member's pending photos for THIS DO (`lib/pod-photo-claim.ts`, `podPhotoClaimable`).
- Earlier delivery attempts (the POD an Undo delivered took off) are read by `GET /:id/pod-attempts` (newest first, `photo_count` instead of keys) and `GET /:id/pod-attempts/:attemptId/photo/:n`, both on the DO area guard, the active company and the order id. Shown collapsed under the current POD on the desktop DO page and the phone's DO detail (`DoEarlierPodAttempts.tsx`, photos PDF via `PodPhotoAlbum`).
- The DO shows its sales order's payments read-only (`useSalesOrderPayments`; `error` is a required prop). There is no separate DO payment ledger — money is taken on the SO (the removed `delivery_order_payments` endpoints served a table production never had, #3835).
- The DO reaches AutoCount by transfer: the create returns `acNotSent` and the New screen calls `notifyAcNotSent`; it never blocks.
- The status handler's only AutoCount call is `enqueueCancel` on CANCELLED, after the downstream check; a sign-off never reaches AutoCount (its DO has no such field).
- A line added to a DO that AutoCount already holds is declared through `newLineIds`.
- Any `ALTER TABLE` on `scm.delivery_orders` or `scm.delivery_order_items` must bound its lock wait (short `lock_timeout` with retries).

Desktop / mobile parity
- Change together: list (`MfgDeliveryOrdersListV2.tsx` ↔ `MobileModuleList.tsx`), detail (`DeliveryOrderDetailV2.tsx` ↔ `MobileModuleDetail.tsx`), header edit and lock (`DeliveryOrderNewV2.tsx ?edit=` ↔ `MobileDoHeaderEdit.tsx`, both via `do-header-form.ts` and `do-header-lock.ts`), cancel prompt (`use-do-cancel-action.ts` ↔ `mobile/doc-actions.ts` `DO_CANCEL_PROMPT`), cache invalidation (query hooks ↔ `mobile/sharedInvalidate.ts`).
- Convert to DO Draft (SO right-click and quick-view drawer; phone SO detail `MobileSoDoDraftButton.tsx`) posts `/from-sos` `asDraft: true` for every line with a remainder (`useConvertSoToDoDraft`), same gate as Transfer. Mobile convert (`MobileConvertWizard.tsx`) always posts `asDraft: true`; planning-board converts on both surfaces send an `Idempotency-Key`, and `useCreateMfgDeliveryOrder` takes one too (a duplicate DO deducts stock again).
- Mutations that move SO remaining call `releaseSoSideQueries`; status changes also invalidate `['inventory']`; the DO payments query key is never persisted to localStorage.

Forms and display
- The DO letterhead (owner-approved, PR #6305) is the header of EVERY printed document, both companies: `shared/src/vendor/scm/lib/doc-letterhead.ts` `drawDocLetterhead`, reached through `drawHeader` (title, `docNo` or null, right-hand lines). The company name stays on one line (shrinks, never wraps); a long title wraps. A new PDF generator must use it (`doc-letterhead.test.ts` lists every generator). Exempt: the packing list (own multi-company head), photo sheets, rack labels.
- A DO opened from an SO takes its DO date, customer delivery date and every line date from the SO's `customer_delivery_date` (today when blank), plus branding; `/from-sos` does the same server-side. A blank DO opens on today.
- Changing the header customer delivery date moves every line not overridden (`cascadeLineDeliveryDate`), on the desktop form and the phone header edit.
- Line payloads use `lineDeliveryDate` and `lineDeliveryDateOverridden`.
- Variants seed from line 1 when a line is added, with no live cascade afterwards (categories `null`).
- The address uses the shared State / City / Postcode cascade; picking a State fills Sales location.
- FOC is computed only by `isFocLine`. The History drawer is keyed on the header UUID, not the DO number.

Migrated documents
- Migrated DOs copy the customer block and `DO_SALES_CARRY` (salesperson, agent, branding, ref) from the SO, and the ship-from branch from `backend/scripts/lib/ac-do-location.mjs` (book header, else unanimous line locations, else NULL and reported).
- Where colour cannot pair an AutoCount line to one SO line the writer writes no link; substituted codes carry `ac_substituted = true` with `so_item_id` NULL; retired duplicates are `qty = 0` with a `[ZEROED` note. All are expected shapes, not errors.

## Gotchas

- Hand-typed status pairs or lists drifted — use the `do-shipped-states.ts` predicates; `doDeliveredOneHome.test.ts` catches copies.
- COMPLETED is not a DO status; a non-enum label in a bucket or `.eq('status', …)` fails with 22P02 — every bucket value must be an enum member.
- The shared `HELD_OR_TERM` on the DO list killed the whole page (`do_status` has no ON_HOLD) — read the marker.
- A Confirm that wrote DISPATCHED skipped Confirmed — Confirm writes LOADED.
- Gating the signature on `canvas.toDataURL()` stored blank PNGs — gate on a real pointer stroke.
- A board button PATCHed DELIVERED with no evidence — send drivers to Mobile POD.
- Trusting the client's `itemGroup` checked and deducted an empty bucket — resolve it from the SKU.
- Empty shipped DOs made the SO sync release delivered orders — never empty or delete a shipped DO; repair by re-parenting lines found by `so_item_id`.
- The desktop line date was posted as `deliveryDate` and silently dropped — keep `lineDeliveryDate`.
- Omitting `asDraft` on `/from-sos` confirms and deducts — send it when a reviewable draft is wanted.
- A persisted payments cache became a driver's balance — keep payment sub-keys out of persistence.
- The sales scope needs the Houzs user id (`houzsUser.id`), not `user.id`; no identity and no view-all is a 403, never an empty list.
- `delivery_state` means three things (SO detail quantity rollup, board derivation, stored manual override) — do not read across them.
- Copying the SO's `customer_delivery_date` or the DO's `do_date` as a migrated DO's delivery date was wrong — dates come from the AutoCount line export (`backend/scripts/repair-delivery-dates-from-book.mjs`).
- `delivery-orders-mfg.ts` is over its size ceiling — add new routes as a separate router on the same prefix (as scan token, photos and revert did).
- The list export `GET /delivery-orders-mfg/export/rows` returns windows of at most 500 delivery orders matching the list's tab, search and sort, one row per line, with no price or amount on a line (the file goes to drivers, 3PLs and customers); money columns are hidden by default.

## Where the code is

- `backend/src/scm/routes/delivery-orders-mfg.ts` — list, detail, create, `/from-sos`, header / line / crew writes, `patchDeliveryOrderStatusHandler`.
- `backend/src/scm/routes/delivery-order-revert.ts` (+ `scm/lib/do-pod-attempts.ts`), `delivery-order-pod-attempts.ts`, `delivery-order-scan-token.ts`, `delivery-order-item-photos.ts`, `loading-list.ts`, `document-cancel-routes.ts` (`cancelApprovalGuard`); mounts in `backend/src/scm/index.ts`.
- `backend/src/routes/publicDoScan.ts` — public QR scan; `backend/src/scm/lib/do-scan-token.ts`.
- `backend/src/scm/shared/do-shipped-states.ts`, `do-scan-ladder.ts`, `do-header-lock.ts`, `so-deliverable-states.ts` (twins in `frontend/src/vendor/shared/`); `backend/scripts/lib/do-shipped-states.mjs`.
- `backend/src/scm/lib/do-status-buckets.ts`, `do-status-capability.ts`, `downstream-lock.ts`, `do-line-remaining.ts`, `do-over-delivery.ts`, `do-unlinked-so-lines.ts`, `so-delivery-sync.ts`, `sku-category.ts`, `ship-commitment.ts`, `do-live-allocator.ts`, `do-item-row.ts`, `so-to-do-fields.ts`, `check-stock-availability.ts`, `line-link-item-identity.ts`, `fulfillment-costing.ts`, `do-reversal.ts`.
- `backend/scripts/lib/migrated-do-writer.mjs`, `ac-do-location.mjs`, `customer-block.mjs`.
- `frontend/src/pages/scm-v2/MfgDeliveryOrdersListV2.tsx`, `DeliveryOrderDetailV2.tsx`, `DeliveryOrderNewV2.tsx`, `DeliveryOrderFromSo.tsx`, `DeliveryOrderDetailListing.tsx`, `row-menus.ts`, `do-list-status.ts`, `use-do-cancel-action.ts`, `DoLoadScan.tsx`, `LoadingList.tsx`.
- `frontend/src/pages/PublicDoScan.tsx`, `frontend/src/pages/PublicDoScanBasket.tsx`.
- `frontend/src/vendor/scm/lib/delivery-order-queries.ts`, `do-header-form.ts`, `delivery-order-pdf.ts`, `delivery-order-theme.ts`, `line-delivery-date-cascade.ts`, `foc-line.ts`; `frontend/src/auth/salesAccess.ts`.
- `frontend/src/mobile/MobileModuleList.tsx`, `MobileModuleDetail.tsx`, `MobileDoHeaderEdit.tsx`, `MobilePOD.tsx`, `MobileConvertWizard.tsx`, `MobileDeliveryPlanning.tsx`, `doc-actions.ts`, `sharedInvalidate.ts`.
- Source chain (owner 2026-12-02): DO lines (`GET /:id`) and SO lines (`GET /mfg-sales-orders/:docNo`) carry `source_chains` from `lib/stock-source-chain.ts`: origin (PO / ADJUSTMENT / STOCK_TAKE / CONSIGNMENT = PC Receive / STOCK = un-PO'd GRN stock / OTHER), the GRN, and `via` transfers / returns, read from the DO's lot consumptions and walked back through transfer and return consumptions. One home: `lib/do-line-source.ts` `resolveDoSourceChains` (owner 2026-12-09) - not stocked out yet = what it would take: the SO line's source (its DOs' goods, else its allocated batch, else the MRP READY projection; `state: 'allocated'`). The PO an SO line was bought on is never a source on its own, and a PC Order batch is never a Source PO. Guard: `backend/tests/oneSourceHome.test.ts`. The PO chips stay the source-po-trace answer; the chips (`components/SourceChainChips.tsx`, phone `SourceChainRowMobile`) add the GRN / via and replace "STOCK ADJ" with the document number. The printed pick list Source column reads the same.
