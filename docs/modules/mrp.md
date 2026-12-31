# MRP (finished-goods demand vs supply)

A trading-company MRP: no BOM explosion. Demand = outstanding Sales-Order
lines; supply = on-hand stock + open PO lines; allocation = greedy by
effective delivery date. Pure calculator — no persistence of its own. Used by procurement/purchasing
to decide what to buy, and read by SO/PO/GRN/PI/Inventory screens as
"what covers this line".

## Statuses and flow

- **Queue order** (`stockClaimKey`, the stored allocator and MRP alike): a line on a DRAFT delivery order first (owner 2026-12-10: the draft has not deducted stock, but its goods are held for it; `lib/draft-do-lines.ts`), then an order whose queue date (Delivery Date, else Sales Exemption, else customer date) is within 5 days or already past, then the rest by that same date. Since owner 2026-12-22 an unconfirmed date enters the 5-day window too, so an earlier unconfirmed order is never pushed behind a later confirmed one. Same day: a confirmed Delivery Date goes first, then the earlier processing date.

- **A converted bound line is hard-bound to its PO** (owner, company 1 only:
  bedframe, sofa, Sofa Accessory, Dining, (SP) mattress). Once the SO line is
  on a live PO (not DRAFT, not CANCELLED; `purchase_order_items.so_item_id`),
  that PO is the line's supply from start to finish: what its PO has still to
  deliver (ordered - received on an open PO; `poQty` in
  `lib/hard-bound-batch-binding.ts`) and its own units on hand are never
  pooled; the rest may come from pooled stock. Own goods received but gone
  (showroom transfer, stock-take loss, write-off, another DO) do not keep it
  waiting. A re-convert is capped by what live POs already hold
  (`lib/bound-line-ordered.ts`).
- **A qty cut or variant change frees own-PO goods** (company 1). A live line
  holds its PO's receipt only up to qty - delivered; the rest is free stock. A
  PO line raised for a variant the line no longer wants (both keys non-blank,
  canonically different) is not the line's: not its poQty, not its own batch,
  not its dedicated MRP queue (it is pooled supply of its own variant), and
  its receipt is free stock. The convert cap still counts it.
- **Pooled lines float until DO.** Every other line (and 2990 except the bound lines below) is
  matched by the floating allocator, recomputed on every read and pooled by
  `(warehouse, item_code, variant_key)`; its `so_item_id` is provenance only.
- At DO creation the binding is committed (`committed_po_batch_no` on the DO
  line, including which incoming PO batch a ship-before-arrival takes); from
  then on it is anchored history, never recomputed.
- Each demand line's coverage `source` is `stock` | `po` | `shortage`,
  decided by one shared function (`allocSourceOf`, mirrored byte-identically
  to the frontend). A second, separate question — "is a PO involved at all"
  (`allocSourceCoveringPo`) — is advisory-only for the purchase-side screens
  and can legitimately disagree with `allocSourceOf` on a line that is short
  but still names a covering PO.
- **A sofa set is one batch or nothing** (owner: 1 PO = 1 batch, never split).
  A set is one sofa MODEL on one SO at one warehouse (`sofaSetKey`, shared by
  the PO convert, this plan, the stock allocator and the DO pick and split
  gate); two models on one SO are two sets. On the pooled (company-2) sofa
  path a set is planned from ONE batch (= PO number): a received batch
  whose open lots (`v_inventory_lots_open`, `batch_no`) hold every module
  covers it from `stock` (FIFO-oldest); else one open PO whose lots + open
  qty hold every module covers it as `po` (set ETA = its last module); else
  a PO with units still on order that covers part of it AND was raised for
  this set (one of its lines carries one of the set's `so_item_id`s) is named
  and the rest is `shortage` (complete that PO by amendment, never raise a
  second) — another order's PO, or a hand-raised one, is never named for a
  partial match, so the set stays wholly short and orderable on one new PO
  (BUG-65: 2990-PO-2607-018, raised for the cancelled 2990-SO-2607-024,
  blocked Proceed PO on 2990-SO-2610-005);
  else every module is `shortage` and the whole set is ordered on one PO.
  When no one received batch covers a set, a pooled 2990 line stands on what
  its own PO received and has not shipped, any lot variant, as the allocator
  holds it: it reads `stock` only for units still in that PO's lots, and the
  rest of the set comes from the set's own POs or reads `shortage`.
  Sets the allocator locked (`allocated_batch_no` on every line, batch
  still covering) keep their batch first. Unbatched on-hand never covers a
  sofa set — the same rule the stored allocator applies. Company-1 sofa sets
  take their STOCK from `lib/houzs-sofa-set-binding.ts` (the allocator's own
  function). 2990 DINING (owner 2026-12-08), and every Houzs-bound group
  (bedframe, sofa, Sofa Accessory, (SP) mattress) on a 2990 order CREATED from
  2026-12-17 MYT (owner 2026-12-17; the line's
  `c2_order_bound`, stamped by the database from the order's created_at, never
  a PO, line or amendment date), plan like a Houzs bound line: a PO line linked
  to it is dedicated to it, a sofa set binds through the Houzs set function,
  and with no live PO of its own it may take free on-hand stock (no DS number)
  and an unclaimed stock PO. Free stock an older pooled 2990 order is READY on
  stays that order's (`lib/c2-order-bound.ts`), and goods a bound line stands
  on are not pooled supply too. Every other 2990 line keeps the pooled plan:
  lines draw from the (warehouse, code, variant) bucket and sofa sets from the
  set walk above.
  `SofaSet.batchNo`
  names the batch. One model on two suppliers is refused (Sofa tab, and
  `POST /from-sos` `409 sofa_set_supplier_split`); so is a set that already
  names a PO. Two models of one SO on two suppliers ask "Use more than one supplier?"
  first; `/from-sos` refuses it without `allowSofaSupplierSplit: true`
  (`409 sofa_set_suppliers_unconfirmed`).
- Company-1 hard-bound categories (bedframe, sofa, Sofa Accessory /
  `fabric_accessory`, `dining`, `(SP)` mattress) cover from their own
  dedicated PO line first — never the pooled bucket, in either direction (a bound
  demand line never reads pooled stock; a bound PO line is dedicated and
  leaves the pool), unless its SO line is cancelled or its SO is terminal:
  then it is pooled supply again (also when the PO line's variant is no
  longer the line's). Their STOCK is the allocator's answer
  (`lib/hard-bound-batch-binding.ts`): open lots of the own batch (hard
  binding), then for the remainder any lot no live hard binding holds - freed
  batch, stock PO, no-PO stock-in - matched on a NON-BLANK equal variant (soft
  binding, by delivery date), own selling warehouse. Houzs free ON-HAND stock needs a DS number first (`freeLotOffered`; the allocator then binds it itself); 2990 none.
  FREE supply is one rule (`holdsSupply`, `heldUnits`; DS eligibility too): dead = cancelled line or CANCELLED / CLOSED order; otherwise a line holds only qty less delivered, of its variant; of its OPEN PO qty only what is not yet received (`incomingOwed`). Houzs only: 2990 dining keeps its live-order rule.
  An unowned bound line may read `po` from free incoming PO qty (same item, warehouse, NON-BLANK canonical variant, by date; a sofa set one PO or none; `lib/unowned-incoming-cover.ts`); `/from-sos` checks the picks together on a live read.
  DINING (`isOwnPoOnlyLine`) is own PO only: no free stock, stock PO or transfer; Houzs always, 2990
  on an order created from 2026-12-17 (older 2990 dining keeps its rule). Received
  but no longer on hand is not stock. Older 2990 orders stay pooled/soft.
- **A return is demand again** (owner 2026-12-01, 2026-12-04, both companies).
  A line's demand is ordered - delivered + returned (a non-cancelled delivery
  return of a shipped DO line, `lib/mrp-returned.ts`) in MRP and in the stored
  allocator alike.
- **Pooled and soft-bound goods go strictly by delivery date** (owner
  2026-12-03): no line keeps a unit from an older order; only hard binding is
  exempt, and an order (both companies) Delivery Planning already messaged (Delivery Status past "To Send Delivery Date" and, while postage by SPX is on, not "To Send Postage", `lib/contacted-orders.ts`)
  keeps the READY units it holds once its queue date is within 5 days. Dated later (D), it ranks at D minus 5 days, first on
  that day: only an order due before then takes its units (owner 2026-12-17). 2990 sofa sets rank this way but have no outright hold. The queue date is the order's
  (Delivery Date, else Sales Exemption), in MRP and the stored allocator, both
  companies; a hand-set line date does not rank.
- **No Processing Date, no demand** (owner 2026-09-15, BUG-39). A line whose
  SO has no `processing_date` is not in the allocation at all: no stock
  claim, no PO coverage, no shortage, on every consumer. Unlike
  `includeUndated` this IS a demand filter. Among released orders the
  priority is still the effective delivery date.
- **An SO on hold is not demand** (sister review P3, 2026-11-10). The hold
  marker (`on_hold`, or the legacy `ON_HOLD` status) never writes status, so
  `isDocumentHeld(r.so)` is checked beside `SO_DONE`: a held order claims no
  stock and asks for no PO, matching `firstUnorderableSo`. Releasing the hold
  brings it back on the next read.
- `includeUndated` is **display-only** — it never changes what the allocator
  computes, only which undated rows/sets are shown; a dated line's coverage
  is identical either way (undated demand always sorts last). Default is
  hidden (owner ruling: an undated line is not orderable yet); the
  always-visible **Show no-date** checkbox is the only toggle, and every
  shown undated row is tagged **No date**.
- **Hide stock-check orders** (ticked by default, display-only): hides the lines
  in `frontend/src/pages/scm-v2/mrp-stock-check-hold.ts` (SO + item) and every
  line of an SO on the company's editable list (**Edit list**, SCM config-write;
  `app_settings` key `mrp_hold_sos:company:<id>`, sent as `holdSoDocNos`). The
  label carries the held count. Allocation and Proceed PO are unchanged.
- The default MRP view (no category/warehouse filter, undated hidden) is
  served from a **stored snapshot** (`scm.mrp_snapshots`), refreshed by a
  `*/15` cron and by a manual **Regenerate** button. The cron skips the
  recompute (moves `computed_at` only) when no `scm` row and no lead buffer
  changed since its last full run, at most 60 min (`lib/scm-change-gate.ts`); any filtered or undated
  view, or a company with no snapshot row yet, computes live. A
  category/warehouse filter changes the allocation inputs, not just the
  displayed rows, so a stored result can never be safely post-filtered.
- The PO / GRN / PI / SO **list** enrichments read a second stored run,
  `scm.mrp_list_snapshots` (undated included), refreshed by the same cron and
  writes (`lib/list-mrp-source.ts`). Older than its next refresh plus
  15 min (45 min in office hours, 75 at night and on Sunday) or missing = live, and the list says so; **Refresh** recomputes at most once a minute. Each list
  shows "MRP as of hh:mm". SO detail coverage reads the same snapshot, and runs
  live only when that order was saved after it (`SO_COVERAGE_FROM_SNAPSHOT`).
- The cron refreshes both snapshots every 30 min in office hours (:15 and :45,
  away from the Procurement Overview at :00 and the half-hourly jobs at :03 / :33),
  hourly at :45 otherwise (`lib/cron-cadence.ts`).
- **Transfer instead of PO** (both companies; owner 2026-12-03 Houzs,
  2026-12-17 2990). Each short row (and each short sofa
  set) is offered the same item in the company's other warehouse / showroom / display
  locations (never service or others): same code, same variant (pooled rows the
  exact key, hard-bound rows canonical and non-blank). A location spares on hand
  less MRP's own stock claim for its orders; for hard-bound codes the claim sits
  on the exact batch each local line is bound to (`stockBinds`), the rest oldest
  first; a hard-bound PO batch only up to its free cap; an unbatched hard-bound
  lot behind an older batched lot is not movable. A lot a shipped DO already took (an OUT that consumed no lot, on a line whose `shipped_from` names that PO, same item and warehouse) is not offered (`lib/shipped-open-lots.ts`). Order: warehouse dead (oldest first), buffer, other free, then
  display ("check condition"), dead / buffer by `fillStockAgainstDemand`. A sofa
  set moves from ONE batch: a set standing on batch X (destination stock or its
  PO) only from X, else the whole set from one batch; never part of a set, never
  un-batched or SA / STK numbers. Picked units come out of Proceed PO, earliest
  delivery first (`shared/mrp-transfer-cover.ts`). The list is reused only while no table it is built from has changed (`TRANSFER_PLAN_TABLES`, `lib/mrp-transfer-store.ts`); **Show no-date** is live. Approve re-checks everything
  on a fresh read inside a per-company lock (a second approval gets 409
  `approval_in_progress`; a changed plan 409 `plan_changed`, nothing written) and
  creates one POSTED transfer per route through `createStockTransfer`; each line
  carries its batch, strict (hard-bound unbatched lines strict to unbatched lots).
  A failed route is named next to the created ones (207); it is not rolled back. Needs MRP edit and `scm.warehouse.transfers`. The moved units
  are bound by the normal allocator rerun on post, not pinned to the SOs. The
  panel lists only locations with something free (none: "this needs a PO"); each
  names its stock per PO (no PO: the SA / STK / AutoCount-opening source), rack
  (the DO rack rule; "likely" = suggested) and the SO a bound batch is held for
  (`lib/mrp-transfer-stock.ts`). Code:
  `lib/mrp-transfer-plan.ts`, `lib/mrp-transfer-load.ts`, `routes/mrp-transfers.ts`.
- **Proceed PO refuses a stale plan.** The page sends the plan's
  `computedAt` as `planAsOf`; `POST /from-sos` with `fromMrp` answers 409
  `mrp_plan_stale` (no write, idempotency claim released) when a PO line on any
  picked SO line, on a PO that counts as supply (not DRAFT / CANCELLED), was
  created after it (`lib/mrp-plan-freshness.ts`). A created PO also refreshes
  the stored snapshot in the background, and the page recalculates a stored plan
  after a create or a stale refusal. A caller that sends no `planAsOf` (the
  Procurement Agent, which only drafts) is not checked.

## Permissions

- Backend: `/mrp/*`, `/mrp-lead-times/*` and `/mrp-supplier-lead-times/*` all
  sit behind `scmAreaGuard("scm.procurement.mrp")`
  (`backend/src/scm/index.ts`). `POST /mrp/regenerate` and the lead-time
  writes require `edit` on that area; reading the plan requires only `view`.
- A shortage line's supplier pick is saved per SO line in
  `scm.mrp_line_supplier_picks` (`/mrp-supplier-picks`, behind
  `scmAreaGuard("scm.procurement.po")`: writing needs PO `edit`, reading also
  opens to MRP `view`). The page resolves saved pick, then NB rule supplier,
  then the SKU main supplier, and refuses Proceed PO until the picks loaded. A
  pick stays after the PO is raised.
- On a phone MRP is the same page and the same actions as the computer, drawn
  as cards (`frontend/src/pages/scm-v2/MrpPhone.tsx`, card wording in
  `mrp-phone.ts`): a row per card, everything else behind Show all details,
  filters in one sheet, Proceed PO and Transfers in a bottom bar. A phone opens
  on "To order" when something is short. "Table view" in More draws the
  computer layout.

## Rules that must not break

- Every consumer of coverage ("what covers this line") must read
  `computeMrp`'s output — never re-derive its own allocation. SO drill-down,
  PO/GRN/PI "Assigned SO", the outstanding-SO shortage cap, and the
  reservations endpoint all read the one engine's result.
- A field that decides whether a line enters demand/display must be
  **emitted with the exact same expression** it was filtered by (e.g. a
  line's `category`) — computing it twice as two "equivalent" expressions
  is how rows silently vanish from every tab with no error and no count.
- The product-category enum is **open** (new categories can be added at
  runtime via `acc_register_item_group`) — the tab list must be derived from
  the server's reported category set, never a hard-coded list of categories.
- `effectiveSoDelivery` (`backend/src/scm/shared/effective-delivery.ts`) is
  the **only** definition of "effective delivery date" (override → amended →
  customer date → line date fallback) — MRP, the delivery board, PO
  coverage, `/inventory` reservations and the stock allocator must all read
  this one function, never a per-file `date ?? otherDate` reconstruction.
- On-hand stock lookups are exact-variant only (no fallback); open-PO supply
  still folds a same-warehouse empty-variant pool as a last resort for a
  bucket with no PO of its own — know which of the two you're reading before
  claiming a differing variant guarantees a separate purchase.
- A DISPLAY / SHOWROOM / SERVICE warehouse (`non-selling-warehouse.ts`) must
  never be promised to a customer — MRP itself still reports what such a
  warehouse holds (a different, correct question), but any new
  readiness/promise-facing consumer must apply the non-selling veto, not
  filter MRP's own supply.
- `companyId` is a required parameter on `computeMrp` — never make it
  optional with a permissive default.
- Any multi-row Postgres read here must page (`paginateAll` / chunked `IN`)
  rather than rely on a `.limit(N)` above PostgREST's own row ceiling — a cap
  above the server's actual ceiling produces silent truncation that no
  guard can detect by counting returned rows.
- Item codes must be filtered with `pgrestInList`
  (`backend/src/scm/lib/pgrest-in-list.ts`), never a raw `.in()` — a code
  containing a literal `"` breaks `.in()`'s quoting and silently drops every
  code after it in the same batch.
- `audit-mrp-pairing.mjs` and `check-mrp-so-line.mjs` are read-only replicas
  of the engine's rules — update them in the same PR as any allocation-rule
  change, or they stop being a trustworthy check on production.

## Gotchas

- Do not reintroduce `includeUndated` (or any display flag) into the demand
  filter itself — it must only decide what is shown, never what is
  allocated; a test pins that a dated line always wins a scarce bucket over
  an undated one under either flag value.
- Do not assume a swallowed/caught read is safe here — a silently-zeroed PO
  supply read or lead-time read used to render a phantom shortage or a
  zeroed order-by date as fact; these reads now throw (`mrp_load_failed`)
  rather than degrading silently.
- Do not treat `source === 'po'` as "an order was involved" without a real
  PO number — the deleted `'ordered'` fallback label existed only because a
  hand-written third copy of the source rule had no `stock` arm; a
  fully-received sofa set with no shortage was mislabeled "ordered" with no
  PO to show.
- Do not read `purchase_order_items.so_item_id` (or any stored allocation
  sub-line) as if it caps or binds execution pre-DO — it is provenance
  (why we bought), not a lock. Only `committed_po_batch_no`, written at DO
  creation, is a real binding.
- Do not assume the stored MRP snapshot is a book of record — it is a cache
  only; an empty/missing snapshot row for a company falls back to live
  compute automatically.
- Do not plan a sofa module from its own (warehouse, code, variant) pool —
  the set is the unit; a half-set coverage reads "stock" on a unit the DO
  gate will never release and steers purchasing into a one-module PO that
  can never complete the set.
- Do not add a new hard-bound category/group without updating both
  `isHardBoundLine` (`so-stock-allocation.ts`) and this engine's mirror —
  the two must agree on which lines are dedicated, or one screen reports a
  line covered while the other leaves it pending forever.
- Do not assume moving an existing SKU into or out of a hard-bound category
  (e.g. Accessory → Sofa Accessory) retroactively changes its **open**
  order lines — the product moves immediately, but lines already placed
  keep their original group until a dedicated data-migration script moves
  them.
- Do not compare `poOpen`-only figures against a "how many disagree in
  total" question — a fully-received PO line drops out of `poOpen`, which
  is exactly the state where a wrong dedication does its damage (the
  customer's order reads READY against goods that were never theirs).

## Where the code is

- Engine + route: `backend/src/scm/routes/mrp.ts` (`computeMrp`, `GET /mrp`,
  `mrpLineCoverage` / `mrpReverseCoverage` / `mrpStockAssignment`,
  `POST /mrp/regenerate`), `mrp.test.ts`.
- Backend libs: `backend/src/scm/lib/so-stock-allocation.ts` (the stored,
  DO-time allocator — must stay aligned with the engine), `ship-commitment.ts`,
  `mrp-snapshot.ts`, `lead-time.ts`, `concurrency.ts` (bounded-concurrent
  reads), `non-selling-warehouse.ts`, `so-warehouse.ts`, `supplier-bindings.ts`,
  `pgrest-in-list.ts`, `do-unlinked-coverage.ts`, `po-grouping.ts`,
  `model-category-move.ts`, `bound-line-ordered.ts`.
- Shared (backend + frontend mirror): `backend/src/scm/shared/effective-delivery.ts`,
  `mrp-alloc-source.ts`, `so-terminal-states.ts`, `product-categories.ts`,
  `do-shipped-states.ts`; mirrored at `frontend/src/vendor/shared/`.
- Coverage route: `backend/src/scm/routes/po-so-coverage.ts`.
- Read-only production tools: `backend/scripts/audit-mrp-pairing.mjs`,
  `check-mrp-so-line.mjs`, `probe-mrp-roundtrip-cost.mjs`,
  `probe-undated-demand.mjs`, `probe-staff-reported-flow.mjs`,
  `probe-custom-pillow-binding.mjs`; repairs:
  `repair-po-so-link-from-book.mjs`, `repair-po-so-link-sofa-compartments.mjs`,
  `repair-mrp-po-line-links.mjs`, `recategorise-fabric-accessory.mjs`;
  shared logic `backend/scripts/lib/sofa-po-so-pair.mjs`,
  `hard-bound-group.mjs`, `undated-demand-queries.mjs`.
- Desktop: `frontend/src/pages/scm-v2/Mrp.tsx` (page), `mrp-views.ts` (tab
  list, derived from the server's category set), `mrp-sofa-accessory.ts`,
  `mrp-model-pipeline.ts` (the ONE funnel + grouping — `computeTabModels` — that
  both the page and the export run, so the export can never disagree with the
  screen), `mrp-export-workbook.ts` (the Export button's .xlsx: one styled sheet
  per category tab, v7 layout, fetched per-tab so each sheet's coverage matches
  that tab); data hooks `frontend/src/vendor/scm/lib/mrp-queries.ts`; lead-time
  editor `frontend/src/pages/scm-v2/SupplierLeadTimes.tsx`.
- Export follows the on-screen filters (tab, warehouse, date window, only-
  shortages, search); the Status column is derived from the coverage source
  (stock -> READY, PO -> IN PRODUCTION, shortage -> CONFIRMED) as the MRP plan
  carries no separate SO workflow status.
