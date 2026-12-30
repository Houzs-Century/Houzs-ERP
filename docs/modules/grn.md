# Goods Received Note / GRN (SCM)

The receiving step of the buy chain: PO → GRN → PI, with GRN → Purchase Return
as the send-back branch. This is the document that **creates FIFO stock** —
posting it writes inventory IN movements, so it carries more inventory
machinery than the sibling sales/purchase documents. Used by warehouse /
procurement staff on desktop and mobile. Money is integer sen; all reads/writes
go through `/api/scm/grns`.

## Statuses and flow

- Vocabulary: `DRAFT | POSTED | CANCELLED | CLOSED`. Filter buckets: `draft`=DRAFT,
- The list ticks several drafts and Confirm (N) posts them in turn through the same `/:id/post`; a refused one stays a draft and the summary names it.
  `posted`=POSTED+CLOSED (a CLOSED GRN's stock IN still stands), `cancelled`=CANCELLED.
- `DRAFT`: create with `asDraft:true`. Commits no stock and no PO rollup. Sending
  `status:'DRAFT'` directly in the body is rejected — `asDraft` is the only way in.
- `POSTED`: set by create-as-posted, `PATCH /:id/post`, or the from-PO converts —
  all funnel through the one chokepoint `postGrnAndRollup` (`grns.ts`), which flips
  status first (atomic CAS on the status the caller saw) and only then recounts the PO's
  `received_qty`, so this GRN's own lines are included. `GRN_POST_MODE=atomic` (default):
  flip, recount, landed allocation and stock IN are ONE transaction (`lib/stock-post-tx.ts`);
  any failure rolls all back, 503 "Nothing was posted". Reconciles, racks, SO allocation run
  after commit (`lib/grn-post-tail.ts`). `two-step` = old path, rollback switch only.
- `CANCELLED`: `PATCH /:id/cancel`. A DRAFT writes no stock OUT. A POSTED GRN
  reverses the IN per line out of the lot this GRN created (never an older lot of
  the same PO batch), and is refused (409 `goods_already_moved`, fail-closed
  `lib/stock-reverse-guard.ts`) when that lot was already drawn on, or (409
  `grn_has_downstream`) while a live REPAIR return holds any of its units. Both recount the PO's `received_qty` and queue the SO allocation
  re-walk (a bound SO line is lit by its PO's `received_qty`).
- The recount (`recomputePoReceived`) stops before writing when any of its reads
  fails and returns `{ ok: false, reason }`; the stored `received_qty` and PO
  status stay as they were. Atomic post rolls back on it; two-step records `RECOUNT_FAILED` on the GRN's audit
  trail, cancel returns it in `cancelErrors`. Before 2026-10-16 a failed read was
  taken as "no receipts" and wrote 0 (READY audit F2).
- `CLOSED`: nothing in the backend writes this anymore; it is a read-only legacy
  terminal that still blocks a re-post.
- `ON_HOLD` is a marker beside the status, not a status overwrite (`PATCH /:id/hold`).
  A held GRN still reads POSTED and its stock stands; the only effect is that the
  three PI-from-GRN billing paths must check `on_hold` explicitly and refuse
  (`grn_on_hold`) — the status alone no longer excludes it.
- `migrated_no_stock` marks the AutoCount-cutover receipts: POSTED, but with no
  inventory movement behind them on purpose (their stock entered via the AutoCount
  balance snapshot). All stock-side effects (cancel reversal, relocate, line
  add/edit/delete deltas) are skipped for these; paperwork (PO rollup, audit row,
  AutoCount outbox, header totals) still runs.
- Two DRAFT GRNs may legitimately coexist against the same PO line (a DRAFT commits
  no `received_qty`); only one can win the CAS at post, the loser gets `already_posting`.
- No revision/amendment mechanism exists (no `grn_revisions` table). Correct a GRN
  by editing while still editable, or cancel + re-create; once a PI/PR has drawn on
  it, the sanctioned fix is a Purchase Return.

## Permissions

- Backend: every `/api/scm/grns/*` route sits behind `scmAreaGuard("scm.procurement.grn")`
  (`backend/src/scm/index.ts`).
- Desktop route: `<ScmGuard area="scm.procurement.grn">` (`frontend/src/App.tsx`).
- Mobile create (`+` on the list, the convert wizard, direct create): gated by
  `canOperateGoodsReceipts(can, pageAccess)` (`frontend/src/auth/salesAccess.ts`),
  which mirrors the backend area guard's `edit` requirement — a view-only mobile
  user can no longer reach a create/convert flow that only 403s at the end.
- Mobile add-line: `mayAddLine` (`frontend/src/mobile/mobile-add-line.ts`) — same
  `canOperateGoodsReceipts` check plus the shared line-lock state.
- **Posting is its own permission** — position capability `scm.grn.post`
  ("Post GRN", Roles & Permissions matrix; `*` positions pass). Without it, GRN
  edit can only save DRAFTs, edit them and set racks. Enforced on every path that
  posts — `POST /` without `asDraft`, `POST /from-pos`, `POST /from-po-items`,
  `PATCH /:id/post` — by `grnPostRefusal` (`scm/lib/grn-post-capability.ts`),
  before any write (`403 capability_required`). UI mirror:
  `canPostGoodsReceipts` (`auth/salesAccess.ts`) hides Post / Create-and-post on
  desktop (`GrnNew`, `GoodsReceivedDetailV2`) and phone (`MobileModuleDetail`,
  `MobilePurchaseDocNew`). Owner 2026-10-01: the storekeeper receives (drafts +
  scans racks), the purchaser posts. Seeded to Operation Executive, Operation
  Manager, Procurement/Purchasing (`20261002T1200_grn_post_capability.sql`); the
  `storekeeper` profile (Storekeeper, Warehouse Crew KL) has GRN edit for this.

## Rules that must not break

- All stock/status mutation goes through `postGrnAndRollup`; the flip is a CAS on
  the status the CALLER saw (required `expectedStatus`: confirm passes the DRAFT it
  loaded, creates pass what they inserted), never a fresh read inside the chokepoint
  and never a blind `.neq('status', 'CLOSED')` update. A fresh read let the second
  of two simultaneous confirms CAS POSTED -> POSTED and book the stock twice.
- A from-PO convert makes one GRN per supplier AND PO ship-to warehouse: posting
  books every line into the header warehouse, so two warehouses never share a GRN.
- Delivery-order scan: a PO printed with its location in place of `HC-PO`
  (`SRW-2610-021`) counts only when that PO ships to a warehouse whose code starts
  with that location. With no item match it drafts everything the named POs still
  owe; for 2+ POs only when the delivery order's qty per PO equals what each owes.
  A colour printed on a row (COVE-09) must agree with the PO line's variants colour
  (`grn-scan-colour.ts`); rows of one line on several racks become its rack split.
- `PATCH /:id` (header) and all three create paths must scope by company on both
  the read and the write — the service-role client bypasses RLS, so the app-level
  predicate is the only isolation; use `maybeSingle()` on the scoped update, not
  `single()`, so a genuine zero-row (out-of-company) match reports 404, not 500.
- Cross-company PO is refused at create (`firstCrossCompanyPo`) — receiving another
  company's PO would post its stock and cost into the active company's books.
- A GRN may be created **without a parent PO** — a manual receipt (repair charge,
  one-off fee, freight-only): `POST /` requires only a supplier, and the header's
  `purchase_order_id` is **nullable** (each line still carries its own
  `purchase_order_item_id`, or null). The DB column shipped NOT NULL while the
  route already wrote `null`, so every manual receipt 500'd as the generic "system
  hit a problem" — `20260922T0900_grns_purchase_order_id_nullable.sql` (#4222)
  dropped it. Keep it nullable; do not re-add the constraint.
- A non-MYR GRN must have a positive exchange rate (master or operator-entered)
  before it can post — `422 foreign_rate_unset`. Never default an unset rate to 1.
- A line that would receive stock at zero cost, for a SKU previously received at a
  real price, is refused (`422 zero_cost_receipt`) unless the operator enters a
  price or ticks per-line "Received free" with a reason; the ack columns
  (who/when) are stamped from the session, never from the request body.
- `findUnlinkedPoLines` refuses adding a line for a material the header's PO
  already carries without linking it (`409 unlinked_po_lines`) on `POST /` and
  `POST /:id/items` — prevents the same delivery being received twice under two
  different lines.
- A `purchase_order_item_id` passed from the client must name the SAME product as
  the GRN line, checked by `line-link-item-identity.ts` (`409
  link_material_mismatch`); a failed identity read must refuse (503), never pass.
- A supplier DO number already on another live receipt of the same supplier and company asks first
  (409 `supplier_do_received_twice`, `lib/supplier-do-twice.ts`): create, from-PO and a header edit that
  changes the number. `receiveAnyway: true` saves; the screens ask through `authedFetch`.
- A `purchase_order_item_id` must also be on a PO from the GRN's OWN supplier
  (`lib/grn-po-supplier.ts`, `409 po_supplier_mismatch`; a failed read is 503).
  Checked on `POST /`, `POST /:id/items`, and on `PATCH /:id` when `supplierId`
  changes while PO-linked lines exist. `/from-pos` refuses `mixed_suppliers` and
  `/from-po-items` makes one GRN per supplier, so those paths cannot mix.
- `grnHasDownstream` blocks line add/edit/delete **and cancel** once any line has
  `invoiced_qty > 0` or `returned_qty > 0` (a PI/PR has drawn on it).
- `grnReverseWouldGoNegative` blocks cancel and warehouse relocation once the
  received stock has been consumed downstream (shipped/used) — directs the
  operator to a Purchase Return instead.
  A bucket short on hand still passes when this GRN's own lots hold the full
  quantity: it was below zero before the receipt and nobody drew on it.
- Header PATCH: once a live PI/PR exists, `supplier_id` / `currency` /
  `exchange_rate` / `allocation_method` freeze (`409 grn_header_inherited_locked`);
  other header fields, including warehouse, stay editable — a warehouse change on
  a POSTED GRN physically moves stock (OUT of old + IN to new) and is NOT gated by
  `grnHasDownstream`. The move is one insert written BEFORE the header: a failed
  insert refuses (`relocate_failed`, warehouse unchanged); a failed header save
  after it moves the stock back (`relocate_stranded` if that also fails). The OUT
  names the GRN's own receipt (empties exactly its lot); both rows carry that lot's
  batch and the IN its exact cost; a unit no longer in that lot (used, or not
  traceable) refuses the change (`409 goods_already_moved`); the GRN's placements on old-warehouse racks come off and
  line rack choices there are cleared (`lib/grn-relocation.ts`).
- Service/freight lines never create inventory movements (goods lines only); their
  amount is pooled and spread across goods lines by the header's `allocation_method`.
- `item_group` / stock variant key for a hand-entered line is resolved server-side
  from `mfg_products.category`, never trusted from the caller's raw value — it
  decides the stock bucket a sofa/bedframe SKU lands in.
- `queueAcGrnEdit` (the AutoCount outbox call on header PATCH / line add / edit /
  delete) requires the caller's own `sb` client explicitly — it must be the same
  client as any surrounding transaction, or a rollback can leave the outbox row
  committed for a document write that never happened.
- Line DELETE and cancel (`DELETE /:id/items/:itemId`, `PATCH /:id/cancel`) run
  inside one DB transaction (`runScmPgCommand`): document write, stock reversal,
  audit row, AutoCount outbox row and SO-allocation recompute request commit
  together or not at all; answers `503` if no direct DB connection is available
  rather than risk a half-written reversal. Every step of the line DELETE (PO
  recount, header read, warehouse, stock OUT) is checked and a failure rolls the
  delete back. The other four GRN write paths are still best-effort.
- Every pre-write refusal must release the request's idempotency key
  (`refuseWithoutWriting` / `refuseZeroCostReceipt`) so a corrected resubmit is not
  permanently blocked by its own failed first attempt.
- `total_sen` on the list is always the stored header value, never a re-sum of
  lines (a line sum ignores `discount_sen`).
- Every mutation that can move inventory must invalidate the `['inventory']` query
  key on the frontend, or Stock Card / inventory list goes stale after a post,
  from-PO convert, header warehouse change, or line CRUD on a POSTED GRN.
- Desktop and mobile must share the same helpers rather than re-implement: the
  zero-cost remedy (`vendor/scm/lib/zero-cost-refusal.ts`), the add-line lock
  (`vendor/scm/lib/line-add-lock.ts`), and the per-line PO reference
  (`vendor/scm/lib/line-po-link.ts`).

- Line rack: `PATCH /:id/items/:itemId/rack` (`lib/grn-line-rack.ts`) sets,
  changes or clears one line's `rack_id` after the GRN exists — the New GRN form
  is no longer the only place. Placement only (no stock, money or AutoCount), so
  it is NOT behind the PI/PR child-lock; refused on CANCELLED/CLOSED. On a POSTED
  GRN it mirrors the rack ledger: none->rack places (STOCK_IN), rack->rack moves
  the placed row keeping `source_grn_id` (TRANSFER), rack->none pulls it
  (STOCK_OUT). If the placed row was already moved on the rack board it refuses
  (`rack_already_moved`) rather than placing the goods twice. Both surfaces:
  desktop Edit mode (`GoodsReceivedDetail`) and the phone receipt detail
  (`MobileGrnLineRack`, saves on pick), and the Goods Receipt list's side panel (`GrnDrawerRack`, saves on pick; a split line is shown only). On a DRAFT split editor the FIRST rack of an unplaced line takes the whole line on the pick (`placeWhole`); only a second rack asks for its qty + Add. Rack pickers commit on Enter when the typed term names one rack (`enterPick` in `SearchableSelect`); who may change it and the option list
  live in the shared `vendor/scm/lib/grn-line-rack.ts` (`useGrnRackOptions`:
  this company's racks of the receipt's warehouse, plain labels for reading a
  saved pick back, and picker labels carrying the OTHER companies' stock on the
  same shelf — "Rack L5.1 · HC 6 pcs" — from `GET /warehouse/cross-company`,
  because a shelf that reads EMPTY on this company's board may be full of the
  other company's goods; see warehouses.md on one building, one record per
  company). The phone's create
  forms still have no rack — set it on the detail after creating. Creating a GRN on
  the phone — the PO convert wizard or the manual form, draft or not — opens the
  new receipt's card (`MobileApp` on the GRN `id` the create returns), so the
  racks are set next without finding it in the list (owner 2026-10-02). The phone
  row also has **Scan**: it reads a shelf's rack sticker (`HZRACK:<label>`) and
  resolves it among the racks of the GRN's own warehouse via
  `vendor/scm/lib/rack-qr.ts`, then saves through the same PATCH. A sticker of
  another warehouse or any other QR is explained, never saved. This is the
  storekeeper's put-away step of the receiving flow the owner chose 2026-10-01:
  storekeeper converts the PO to a DRAFT on the phone and scans each line's
  shelf; the purchaser posts, and posting places the goods on those racks.
- Line rack SPLIT (owner 2026-10-02): a DRAFT line can go on several racks, each
  with a qty, in `scm.grn_item_racks` (`20261002T1400_grn_item_racks.sql`).
  `GET /:id/racks` reads a GRN's split rows; `PUT /:id/items/:itemId/racks`
  replaces one line's split (DRAFT only, `409 grn_not_draft` otherwise; racks
  must be in the GRN's warehouse; total may be LESS than `qty_accepted` while
  scanning, never more). `PATCH /:id/post` refuses `409 rack_split_incomplete`
  until every split line's racks add up to `qty_accepted` (a line with no rack at
  all is fine: racks are optional at Post, owner decision); posting then places
  one rack row per share (`planGrnPlacements` in `lib/grn-line-racks.ts`, read
  by `grn-rack-sync.ts`). `grn_items.rack_id` = the one rack when a split uses
  one, NULL when several — a reader that only knows `rack_id` never names one
  shelf for goods on three. The one-rack PATCH on a DRAFT replaces a split; on a
  POSTED split line it refuses `409 rack_split_posted` (move on the rack board).
  Rule: `scm/shared/rack-split.ts`, byte-mirrored in `vendor/shared/` (canonical
  test). UI: `useGrnLineRackSplit` (`vendor/scm/lib/grn-line-rack.ts`) rendered by
  `MobileGrnLineRack` (scan/pick + qty) and desktop `GrnRackSplitField` (edit
  mode). Adding a shelf to a line that sits whole on one other rack takes the
  qty off that rack (`addRackShare`). The desktop VIEW page (`GoodsReceivedDetailV2`) has a
  Racks column (`L3.1 ×6, L3.2 ×4`, plus "N not on a rack" for a partly placed
  line), formatted by the shared `lineRackSummary` (owner 2026-10-02).
- The printed GRN names the receiving warehouse in GRN DETAILS: the detail GET
  returns `warehouse_name` beside `warehouse_code` (from the company-scoped GRN's
  own `warehouse_id`); the PDF prints the name, else the code, and omits the row
  when the GRN recorded none (Conts-ERP #717). `grn-pdf-warehouse.test.ts`.

## Gotchas

- Don't read `PATCH /:id/post`'s 200 as success alone — it can carry
  `movementErrors` in-band (stock write partially refused); always surface
  `reportInBandFailure`, not just the HTTP status.
- Don't leave a stock-moving mutation hook without `onError` — a refused post must
  tell the operator the stock was NOT received, not fail silently.
- Don't cap or client-side-filter the from-PO picker read — a `.limit()` combined
  with JS-side filtering silently hides genuinely outstanding PO lines; filter
  dead statuses in SQL, page without a cap, and apply `?poId=` server-side.
- Don't let an empty picker result imply "everything is received" — it must say
  *why* it is empty (`scope` payload), and only a verified-complete case may claim
  completion.
- Don't give a picker's scope parameter a default — `useOutstandingPoItems(poIds)`
  requires it, because an optional scope silently gets every forgetful caller the
  unscoped (slower, looser) read.
- Don't assume `grnReverseWouldGoNegative` is a safety net for migrated receipts —
  it passes for `migrated_no_stock` GRNs too (the units really are on hand from the
  snapshot), so those documents must be excluded from reversal explicitly, not
  relying on this guard alone.
- Don't retype a line's `item_code` after creation without re-running the
  unlinked-line guard — the edit path (`PATCH /:id/items/:itemId`) currently skips
  it, so a hand-added line can be walked onto a PO's own material in two legal
  steps (known open gap, same shape on Purchase Return / DO / SI edit paths).
- Don't hoist a route handler's body out of its inline `grns.<verb>(...)`
  registration — `autocountWritebackCells.test.ts` and
  `grnPreWriteRefusalsReleaseKey.test.ts` anchor on the route block text; a hoisted
  body falls outside what they scan.
- Don't trust `linked_ac_docno` as the receipt's own AutoCount number — it holds
  the **purchase order's** AutoCount number; the receipt's own number is
  `linked_ac_gr_docno`.
- Don't seed a currency's master exchange rate to `1` as a shortcut (e.g. for
  CNY/RMB) — that is exactly the mis-costing the FX guard exists to prevent; leave
  it unset so the guard forces a real rate at post time.
- Don't add a remedy (e.g. zero-cost ack) to only one surface — the mobile app
  needs its own UI for every refusal desktop can clear, or a correct, readable
  refusal still dead-ends a warehouse-floor user.
- Don't assume `grn_items.variants` self-corrects when the parent PO line is
  fixed — it is a snapshot taken at receipt and nothing re-syncs it; a wrong value
  survives every later correction upstream.

## Files and photos (`/grns/:id/files`)

Since 2026-11-09 (backlog A3, sister Conts-ERP#278) a GRN keeps attached files: the supplier's paperwork, an invoice scan, photos of the goods. Images (JPEG / PNG / WebP) and PDFs, 20 MB each, many per document.

- `POST /:id/files` `{fileName, mime, dataBase64}`, `GET /:id/files` (rows + `locked`), `GET /:id/files/:fileId` (streams), `DELETE /:id/files/:fileId`.
- Write = `edit` on `scm.procurement.grn`, the same `scmAreaGuard` that gates every other write here; the router passes `mayWrite` because this document has no flat permission key.
- `CANCELLED` takes no more files. A file stops being removable once the document is finished: `CLOSED` (legacy; nothing writes it today, so in practice a file stays removable while the GRN is live). Not at posting, on purpose.
- Index `scm.grn_files` (mig `20261110T0300_scm_flow_doc_files.sql`), bytes in the SLIPS R2 bucket under `grn-files/<company>/<doc>/<uuid>.<ext>`. Company-scoped on every read and write.
- UI: the Files card (`FlowDocFilesCard`) on the desktop detail page and on the phone's generic detail screen (`MobileModuleDetail`), both through `vendor/scm/lib/flow-doc-files.ts`.
- Code: `backend/src/scm/routes/flow-doc-files.ts` (one spec per document over `lib/doc-files.ts`). Tests: `backend/tests/flowDocFiles.test.ts`, `frontend/src/vendor/scm/components/FlowDocFilesCard.test.tsx`.

## Where the code is

- Routes: `backend/src/scm/routes/grns.ts` (mounted at `/api/scm/grns`),
  `backend/src/scm/routes/grn-exports.ts`. The from-PO-items convert logic lives
  in the off-request core `createDraftGrnsFromPoItemsCore` (draft-only, no post)
  so the OCR scan queue raises the same draft via `createDraftGrnFromPoItems`; the
  HTTP `/from-po-items` handler calls the core then posts.
- Backend libs: `backend/src/scm/lib/outstanding-po-lines.ts` (from-PO picker read),
  `grn-unlinked-po-lines.ts`, `zero-cost-receipt-guard.ts`,
  `line-link-item-identity.ts`, `grn-inherited-lock.ts`, `ac-grn-outbox.ts`,
  `grn-cancel-reversal.ts`, `fx-guard.ts`, `recost.ts`, `sku-category.ts`,
  `line-po-ref.ts`, `downstream-lock.ts`.
- Desktop: `frontend/src/pages/scm-v2/GoodsReceivedListV2.tsx` (list),
  `GoodsReceivedDetailV2.tsx` (read), `GoodsReceivedDetail.tsx` (edit),
  `GrnNew.tsx` (create), `GrnFromPo.tsx` (from-PO convert).
- Frontend data hooks: `frontend/src/vendor/scm/lib/grn-queries.ts`.
- Shared vendor libs: `frontend/src/vendor/scm/lib/zero-cost-refusal.ts`,
  `line-po-link.ts`, `line-add-lock.ts`, `add-line-handoff.ts`,
  `special-order-surface.ts`, `grn-list-export.ts`, `status-pill.ts`,
  `warehouse-label.ts`.
- Mobile: `frontend/src/mobile/MobileModuleList.tsx`, `MobileModuleDetail.tsx`,
  `MobileConvertWizard.tsx`, `MobilePurchaseDocNew.tsx`, `MobileGrnZeroCost.tsx`,
  `MobileLinePoRef.tsx`, `MobileAddLine.tsx`, `MobileGrnLineRack.tsx`.
- Auth: `frontend/src/auth/salesAccess.ts` (`canOperateGoodsReceipts`).
