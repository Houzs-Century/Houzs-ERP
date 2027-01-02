# ERP → Venture Portal live sales-order feed

Pushes every changed Houzs sales order — lines, **their costs**, payments,
and cancellations — to the Venture Portal, which pays Revenue Department
commission from it. Replaces a monthly hand-exported `.xlsx`. Used by whoever
administers sync connections (Settings) and read by Finance/Revenue ops
checking delivery status. The same switch and key also push the product
catalogue, **items only** — see [Catalogue push](#catalogue-push-items-only) —
the PMS's Sales Attending — see [Sales Attending push](#sales-attending-push) —
the commission paid on each order — see [Commission push](#commission-push) —
[2990's retail prices](#retail-price-push-2990-only) and, on a switch of its own,
[2990's delivery photos](#delivery-photo-push-2990-sofas-only). One part comes the other way:
[2990's product photos](#product-photos-2990-fetched-from-marketing-view).

## Statuses and flow

Ships **off** behind three gates, all of which must be set from the
**Venture Portal Feed** page (never by hand):

| gate | where | default |
|---|---|---|
| switch + company scope | `scm.app_config` key `scm.venture_portal_feed` | `'off'` |
| receiver URL | `scm.sync_config` key `vp.url` | absent |
| shared secret | `scm.sync_config` key `vp.secret` | absent |
| brands the portal pays on | `scm.sync_config` key `vp.brands` | `AKEMI,DUNLOPILLO,ERGOTEX,ZANOTTI` (seeded) |

`vp.since` is a fourth, optional date floor: an order dated before it is
skipped without a request, except one whose salesperson's `scm.staff` row is
not active and which took a payment dated on or after it
(`scm.vp_old_orders_wanted`) — the portal pays the colleague who collected the
top-up of a departed salesperson's order. **Capture is unconditional** —
a same-transaction `AFTER` trigger on `mfg_sales_orders` / `_items` /
`_payments` queues an outbox row regardless of the switch; the switch and
config gate only the **drain**, so turning the feed off leaves the queue
intact and turning it on later delivers what accumulated. Re-picking the
event (`project_id`, `fair_match`, `fair_date`) or editing `venue` /
`venue_id` is a change, and so is answering which brand a bill is for
(`vp_brand`); so is a project whose venue, organizer, dates or status change
— `trg_vp_outbox_project` queues every order pointing at it.

Outbox row: `pending → sent | failed | skipped`; parked `failed` at 6
attempts. Three drain paths: (1) the saving request itself schedules a drain
~1.5s after its response (`kickVenturePortalDrain`, collapses a burst of
edits into one delivery, sweeps up to 4×25=100 docs, re-sweeps when a full
batch left the queue, or after the same wait when an order was saved again
while in flight); (2) the unchanged `*/5` cron
(`drainVenturePortalOutbox`) — the zero-loss guarantee; (3) the `3,33` cron
(`reconcileVenturePortalOutbox`) requeues any in-scope order with no
delivered row, and any such old order whose newest change, or newest payment
dated on or after `vp.since`, never reached the portal (a sent row alone is
not enough: the first backfill sent them before the portal had a date floor).
**Trigger-written rows drain before backfill/RECONCILE rows**
within a sweep — a live save must never queue behind a backlog.

Response taxonomy (deliberately NOT the portal contract's "retry forever on
non-2xx"):

| answer | outcome | costs an attempt? |
|---|---|---|
| 2xx | `sent` | yes |
| 401 / 503 | stays `pending` | no — ours to fix, not the document's |
| 400 / 422 | `failed` at once | yes — the portal could not read it; will not self-heal |
| 5xx / timeout / transport | stays `pending` | yes — parked `failed` at 6; the half-hourly reconcile re-queues it after 1 h unless a later row already carries the order (400 / 422 stay parked) |

## Permissions

- `scm.venture_portal.read` — see the switch state, queue, deliveries,
  failures.
- `scm.venture_portal.manage` — turn on/off, choose companies, set/rotate
  the secret, re-send.
- `settings.manage` — accepted for **both** of the above (whoever already
  owns sync connections owns this).
- The router carries **no `scmAreaGuard`** (listed in
  `SCM_UNGUARDED_PREFIXES`) and is deliberately **cross-company** — the
  company scope is the setting this page edits, so a company predicate here
  would hide the thing being configured from the person configuring it. The
  permission gate is the only boundary.

## Rules that must not break

- **No payload column on the outbox.** This is a state mirror, not an
  operation log — the payload is rebuilt fresh at SEND time from the view,
  never stored at enqueue. Do not add a stored snapshot here.
- **One PENDING row per document** (partial unique index) — ordering across
  repeated edits is handled by rebuilding at send time, never by queuing a
  second pending row. A save that finds the pending row bumps its `revision`
  (`ON CONFLICT (doc_no) WHERE status='pending' DO UPDATE`), and the drain marks
  a row `sent` only while `revision` is still what it read before building the
  payload; otherwise the row stays `pending` (`changed` in the drain summary)
  and goes again. Never `DO NOTHING` here: a save landing between the build and
  the mark would be folded into a delivery that never carried it, and nothing
  would queue the order again.
- The header comes from the **view** `mfg_sales_orders_with_payment_totals`,
  never the base table — `paid_total_sen` / `balance_sen_live` are computed
  there and the portal's deposit gate depends on `balance_sen_live` being
  current.
- The PII/cost strip list must be applied **in SQL** before anything leaves
  the database (minimum privilege) — widening it is safe (the portal reads a
  fixed column list and ignores extras), narrowing it is not.
- A line travels as its row EXCEPT `variants`, which is cut to `fabricCode`,
  `seatHeight`, `legHeight`, `divanHeight`, `gap`, `totalHeight`, `size`,
  `specials` (string elements only; an object value is dropped) and omitted
  when the line has none of them. `extraAddonAmountRM`, `remark`,
  `extraAddonNote` and every other variant key stay here — the portal parses a
  line by those eight and falls back to `description2` without them.
- Each delivery carries `fair`: the picked project (`project_id` →
  `public.projects`) as `projectId`, `code`, `name`, `venue`, `organizer`,
  `brand`, `startDate`, `endDate`, `status`, `eventType` (the event type's
  slug), plus the order's own `match` (`fair_match`) and `fairDate`
  (`fair_date`); `null` when the order has no project. Built from the BASE
  table joined to `projects` — the header view's column list predates
  `project_id` — with named keys only. The portal keeps it as the bill's fair
  and takes its organizer and days over anything typed there, so a wrong
  project on an order is fixed HERE.
- Each delivery carries `vpBrand`: the brand a person said the bill is for
  (`mfg_sales_orders.vp_brand`), `null` when never asked or skipped. The
  order form asks after a save that makes a live order when NOTHING on it names
  a brand — not its `branding`, not one of its lines (BEDFRAME, SERVICE, NONE,
  blank: a bed frame or accessory bill written at a brand's fair) — offering
  the brands the portal has a margin ladder for (`vp.brands`, cut to this
  company's `project_brands`), the linked booth's brand first; the save's
  response carries the question (`scm/lib/vp-brand-ask.ts`) and
  `PUT /mfg-sales-orders/:docNo/vp-brand` takes the answer. Nothing here reads
  the column — `branding` stays as the products say. The portal follows
  `vpBrand` for a bill whose `branding` names no brand.
- `vp_build_payloads` takes an array and answers the whole batch in **one**
  round trip — never recompose per-document in a Worker loop (subrequest
  budget). The salesperson carries `active` and each payment row
  `collected_by_name` (null when nobody is recorded): the portal decides a
  departed salesperson's old order from them, so keep both.
- `PUT /connection` is **https-only** — the body carries a customer name and
  every line's cost.
- The API secret is **write-only** and shown exactly once at generation (48
  chars from a 64-symbol alphabet via `crypto.getRandomValues`) — `GET
  /status` may only ever answer length + last 4 characters + `setAt`, never
  the value.
- `PUT /scope` stamps `updated_by` with the caller's **`scm.staff` uuid**,
  not the integer Houzs user id — the column is a uuid.
- The two populations in any latency measurement — trigger-written SAVE rows
  vs. backfill/RECONCILE rows — must never be pooled; a pooled median reads
  as the feed being far slower than it actually is.

## Gotchas

- `pg_net` is not installed, and the feed does not use `pg_cron` (installed
  2026-12-17 for the Google cache expiry only) — do not move the feed onto it;
  the Worker-side kick already delivers seconds-level latency.
- The kick is an **accelerator only**, not a backfill tool — it cannot see a
  change made outside a Worker request (a migration backfill, a repair
  script, a hand `UPDATE`). Only the trigger + `*/5` cron sweep collects
  those, so both crons must stay wired even with the kick in place.
- A company-wide write-freeze also blocks turning the feed's own switch off
  from the page (the router sits behind `scmWriteFreeze`) — the cron drain
  keeps delivering what is already queued regardless. Known and accepted,
  not a bug to silently patch.
- `portal_outcome` (`applied` / `duplicate` / `stale` / `held` / `skipped`)
  must render **beside** the delivery state, never instead of it — a 200
  (`sent`) row is not necessarily an applied one; a `held` month must never
  read as delivered-and-counted commission.
- Two kicks can legitimately overlap (no in-flight lock, by design) — do not
  add one; a lock would starve a save landing mid-sweep of any kick at all,
  defeating the point. The cost is at most a harmless duplicate POST.
- The migration's DDL (table, triggers, functions) has only been verified by
  running its body read-only against production — it has not been confirmed
  applied via an actual `pg-migrate` run. Check the deploy log rather than
  assuming the objects exist before relying on them.

## Catalogue push (items only)

Each in-scope company's catalogue — SKU master (`mfg_products`, inactive rows
too), Modular models with `allowed_options`, the six Bedframe/Sofa maintenance
pools, special add-ons, fabrics, and master sofa combos (soft-deleted ones
too) — goes to `POST <portal>/api/erp/v1/products` (contract v2). Same switch,
company scope, `vp.url` and `vp.secret` as the orders; `vp.since` does not
apply.

- **No price or cost ever leaves.** `scm.vp_build_catalogue` names every
  column it sends, so a column added to a source table adds nothing.
  Maintenance entries become a string or `{value, active}` (no `priceSen`);
  combos send the KEYS of `prices_by_height` as `heights`, never a value;
  `allowed_options` and `modules` pass `scm.vp_strip_money_keys`. The fabric
  `*_price_tier` fields are PRICE_1/2/3 labels, not money.
- **Receiver**: `vp.url` (https) with its trailing `/sales-orders` replaced by
  `/products`. Any other `vp.url` → nothing is sent and `GET /status` shows
  `catalogue.urlProblem`. Never guess another URL.
- **Cadence: live.** A write to any source table marks
  `scm.venture_portal_catalogue_changes` in the same transaction (statement
  triggers that name only the columns the catalogue sends — a cost, price,
  stock, photo or note update marks nothing). The SCM write kick runs the push
  after its order drain, in the same task, while a mark is present, so a Save
  reaches the portal in seconds; the `*/5` cron runs the same push after its
  drain and stays the safety net for a change made outside a request. Every
  push first clears the marks it covers (a mark written during it earns the
  next push). Each push asks `scm.vp_catalogue_digest` (md5 of the body) and
  builds and sends only when it differs from `delivered_digest` in
  `scm.venture_portal_catalogue_state`. The body is fetched with
  `scm.vp_catalogue_snapshot`, which returns the digest of that same build —
  record that one, never the digest asked first.
- **Split by section only.** One POST unless the body exceeds
  `VP_CATALOGUE_MAX_POST_BYTES` (the portal's host refuses a body over 4.5 MB);
  then whole sections are packed into several POSTs, each with `full: true`.
  Never split one section across two posts: `full` retires every row of a
  carried section the post does not mention. Posts stop at the first refusal.

| answer | `last_outcome` | `delivered_digest` | next run |
|---|---|---|---|
| 2xx on every post | `sent` | this digest | skipped until the catalogue changes |
| 401 / 503 on the first post | `retry` | kept | sends again |
| 400 / 413 / 422 on the first post | `failed` | kept | skipped until the digest changes or somebody forces a send |
| 500 / 502 / 504 / timeout / transport | `retry` | cleared | sends again |
| a refusal after an earlier post of the run was accepted | as above | cleared | as above |

`delivered_digest` must only describe what the portal holds, so it is cleared
whenever the portal MAY now hold something else; a cleared record re-sends
whatever the digest. `POST /catalogue/send` (send now, even when unchanged) needs
the manage keys; `GET /status` → `catalogue` shows each company's row.

## Sales Attending push

Who the PMS lists at each project (a brand's booth at a fair) goes to `POST
<portal>/api/erp/v1/sales-attending`: the portal scores each salesperson's Fair
result at the booth they are listed at, and pays outstation claims for it.
Same switch, company scope, `vp.url` and `vp.secret` as the orders; the receiver
is `vp.url` with its trailing `/sales-orders` replaced by `/sales-attending`
(any other `vp.url` → nothing sent, `GET /status` → `attendance.urlProblem`).

- **The body** (`scm.vp_build_attendance`, one POST per company): `companyId`,
  `since`, `snapshotAt`, and `booths` — EVERY project of the company whose
  `start_date` reads `YYYY-MM-DD` on or after `since`, with or without
  anybody listed, cancelled ones included, ordered by start date then id. Each
  booth: `projectId`, `code`, `name`, `brand`, `venue`, `organizer`,
  `startDate`, `endDate`, `status`, `eventType` (the type's slug) and
  `attendees` — each listed rep's `salesRepId`, `code`, `name` and
  `salespersonId`, the `scm.staff` id of the rep's login (the id the order
  feed sends as the salesperson; `null` without a login), ordered by name.
  Named keys only.
- **The window and the retire rule.** `since` = the first day of the month six
  months back, in Malaysia. The portal retires any of its booths from `since`
  on that a delivery does not list, so the body must always be the WHOLE
  window — never filter it to booths with attendees or to changed rows.
- **Cadence: live.** Statement triggers on `public.projects` (insert, delete,
  and an update of a column the body sends), `public.project_sales_attendees`
  (any write) and `public.sales_reps` (name, code, login, delete) mark
  `scm.venture_portal_attendance_changes`; the mark function swallows its own
  failure, so a PMS save never fails because of the portal. The write kick —
  mounted on `/api/scm/*` and `/api/projects/*` — pushes after the order drain
  and the catalogue while a mark is there; the `*/5` cron runs the same push
  after the catalogue and stays the safety net.
- **Digest and outcomes**: exactly the catalogue's —
  `scm.vp_attendance_digest`, `scm.vp_attendance_snapshot` (the digest of the
  body WITHOUT `snapshotAt`), `scm.venture_portal_attendance_state`, the same
  decision, verdict and table above (one post, so "an earlier post was
  accepted" never happens). There is no send-now button: a list the portal
  refused waits for the next change. `GET /status` → `attendance`.

## Retail price push (2990 only)

`scm.vp_build_retail` → `/retail-prices`, on the `*/5` cron when its digest moved
(`scm.venture_portal_retail_state`; `GET /status` → `retail`). Sofa sets come from
`scm.pos_sofa_combos`. Sender: `venture-portal-retail.ts`; `vpRetailPrices.pg.test.ts`.

- **Selling columns only**, each named one by one: never a cost, never another company
  (NULL). `venturePortalRetailNoCost.test.ts` stops a merge that reads a cost.
- **Keys are only added.** The portal's 2990 Sales page reads the old ones.
- **A level with no row is not for sale there**; no other level stands in. `PRICE_HTL` is
  the POS's Price 4 and `PRICE_4` its Price 5. `fabrics[].sofaAddOn` A / B is tier
  `PRICE_2` / `PRICE_3` of `fabric`, where the code names the Add-on, not the level. With a
  CNR the `sofa with` amount replaces the normal one; a row at 0 means free on purpose.
- `combos[].pickOrder`: when several sets fit a sofa the POS takes the smallest. It must
  stay `rankComboMatches`' own order. `includes`: cushions the price covers and needs.
- `promotions`: only the ones switched on, with Models that are not on the POS left out. `pwp`
  without a PWP price cannot be used; `promo` without one is free. `delivery.rules`: the fee
  replaces the base fee, the highest wins. `orderAddOns` `floor_item`: the first
  `freeFloors` are free. Never a customer, an order, a voucher code or a staff name; home
  vouchers are not in this database.
- **A 200 is a delivery only when the answer says the new parts were kept**
  (`VP_RETAIL_COUNTS`): a receiver older than the list drops what it does not know.
  Otherwise `retry`, and the list goes again every five minutes.
- *Send price list again* on the feed page (`POST /retail/send`, the manage keys) sends it
  also when unchanged or refused.

## Delivery photo push (2990 sofas only)

2990's delivered sofas with the crew's photos, for Marketing to choose from: `POST
/delivery-photos` with the words, then `PUT /delivery-photos/<photoId>` for each photo in the
answer's `want`. `GET /venture-portal-feed/delivery-photos` shows it.

- **Its own switch**: `scm.app_config` `scm.venture_portal_delivery_photos`, sent only when
  `on`, and only while the feed covers 2990. Off stops within 30 seconds; what was sent stays there.
- **Nothing in the driver's path**: no trigger and no call in Complete. On the `*/5` cron
  `scm.vp_deliveries_due` compares what each delivery is now with the digest the portal last took in
  full, so Complete, photos added later, Undo delivered, a cancel and a repair by hand are all found.
- **Delivered** = `DO_ARRIVED_STATES`, at least one photo, a line whose `item_group` is sofa. One that
  no longer stands goes as `withdrawn`, no photos or sofas. `photos` is always the whole list.
- **Never**: a name, phone, email, address, postcode, signature, GPS, price, cost, driver, salesperson
  or note; town only when the locality list knows it. Hidden camera data is taken off each photo,
  orientation kept. Every photo goes as it is (owner): what a picture itself shows is for Marketing to
  judge before using it. `venturePortalDeliveryPrivacy.test.ts` stops a merge that reads a private column.
- **Sofas** (`vp-delivery-sofas.ts`): one per build. Without a build a whole code (2S, 3S) is its own
  sofa and the loose parts of one model and fabric are one. Quantity counts. Parts read left to right
  along the plan at the sofa's own seat size, LHF first and RHF last (never by `x` alone: a corner sofa
  comes out wrong). Seat from `seatHeight`, colour from `colourLabel`, never `variants.summary` (it goes
  stale). `modelId` = the product's model. A one-off code leaves without the remark it was made from.
- **Sent** only once every wanted photo has a final answer; 400 / 410 / 413 / 415 / 422 on a photo is
  final and listed. Words refused (400 / 422) wait for a change or Send again; anything else is tried
  on each run, one photo further each time, after six tries once an hour. A state row is written before
  the first request.
- **Changing what is sent**: the digest covers `vp_delivery_rows`, not what the sender makes of it, so a
  change in the sender alone does not reach deliveries already sent. Change a key there to send all again.

## Product photos (2990), fetched from Marketing View

The photo the 2990 POS shows of a product is put up in the portal's Marketing View. Every minute `GET /product-photos?have=<version>&not=<modelIds>`,
then `GET /product-photos/<photoId>` for each one not here yet, into `product_models.photo_url`, which the POS reads as before.

- **The photo's id is the file's name** (`product-models/<modelId>/<photoId>.<ext>`): the same id is not fetched again. The one before is deleted after.
- **Nothing changes unless the whole list was read** (200). A product it does not name keeps its photo; `photoId: null` takes it off; 503 = held off there, no failure.
- `scm.app_config` `scm.venture_portal_product_photos` keeps the version that is in place and `not`, the products that could not be put in. **While that row exists every other
  way to change a 2990 product photo answers 409 `photo_in_marketing`**; `GET /product-models` marks the rows, so the pages offer none. Houzs's own and the gallery are untouched.
- Recorded as the job `vp-product-photos` every fifth minute only; the minutes between run without `track()`.

## Commission push

What Houzs PAID on each sales order goes to `POST <portal>/api/erp/v1/commission`,
so Houzs Venture can check order by order that it collected right. It only
reads: nothing here changes a close, a mark or an invoice. Same switch, company
scope, `vp.url` and `vp.secret`; the receiver is `vp.url` with its trailing
`/sales-orders` replaced by `/commission` (any other `vp.url` → nothing sent,
`GET /status` → `commission.urlProblem`).

- **The body** (`scm.vp_build_commission`, one POST per company): `companyId`,
  `snapshotAt`, `months`, `marks`, `invoices`. `months` is EVERY closed month of
  `scm.event_commission_closes`, each order with what the close paid it by SO
  date (`paid.so_date` plus the `carried.so_date` lines Finance did not leave
  out), in sen, zero dropped, minus = taken back. `marks` is
  `scm.event_commission_marks` with the reason. `invoices` is the supplier
  invoices whose notes or lines read REVENUE TEAM PAYROLL TO COLLECT BACK, not
  DRAFT or CANCELLED, by the month the text names. Named keys only.
- **Always the whole record**: the portal replaces everything it holds for the
  company, so a month that is reopened leaves the body and the portal with it.
- **Cadence: live.** Statement triggers on the closes, the marks and
  `scm.ap_invoices` (notes, total, status) mark
  `scm.venture_portal_commission_changes`; the mark function swallows its own
  failure, so closing a month never fails because of the portal. The write kick
  pushes it last; the `*/5` cron is the safety net.
- **Digest and outcomes**: exactly Sales Attending's, on
  `scm.venture_portal_commission_state`. `GET /status` → `commission`.

## Where the code is

- `backend/src/db/migrations-pg/20260912T1800_scm_venture_portal_outbox.sql`
  — table, triggers, `vp_build_payloads`, `vp_requeue_undelivered`.
- `backend/src/db/migrations-pg/20260923T1843_scm_vp_catalogue_feed.sql` —
  the catalogue builder, digest, snapshot and money guard, the state table, and
  `vp_build_payloads` with the `variants` allowlist.
- `backend/src/db/migrations-pg/20260924T1100_scm_vp_catalogue_live.sql` —
  the change marks and the statement triggers that write them.
- `backend/src/db/migrations-pg/*_scm_vp_order_fair.sql` — the `fair` key,
  the capture trigger's event columns and `trg_vp_outbox_project`; executed
  by `vpOrderFair.pg.test.ts`.
- `backend/src/db/migrations-pg/*_scm_so_vp_brand.sql` — `vp_brand`, the
  `vpBrand` key and the capture column; executed by
  `backend/tests-pg/vpOrderBrand.pg.test.ts`. The question:
  `backend/src/scm/lib/vp-brand.ts` (rule), `vp-brand-ask.ts` (reads),
  `routes/mfg-so-vp-brand.ts` (the answer), and on the client
  `frontend/src/vendor/scm/lib/vp-brand-prompt.ts` with
  `components/VpBrandPromptBridge.tsx` mounted in both shells.
- `backend/src/db/migrations-pg/*_scm_vp_old_bills.sql` —
  `vp_old_orders_wanted`, the `active` / `collected_by_name` keys and the
  reconcile's old-order statement; executed by
  `backend/tests-pg/vpOldBills.pg.test.ts`.
- `backend/src/scm/lib/venture-portal-catalogue.ts` — the catalogue sender
  (URL, digest decision, section split, response verdict); its SQL is
  executed by `backend/tests-pg/vpCatalogueFeed.pg.test.ts`.
- `backend/src/db/migrations-pg/*_scm_vp_sales_attending.sql` and
  `backend/src/scm/lib/venture-portal-attendance.ts` — the Sales Attending
  builder, digest, state, marks and sender (it reuses the catalogue's URL,
  decision and verdict); executed by `vpSalesAttending.pg.test.ts`.
- `backend/src/db/migrations-pg/*_scm_vp_commission.sql` and
  `backend/src/scm/lib/venture-portal-commission.ts` — the commission builder,
  digest, state, marks and sender; executed by `vpCommission.pg.test.ts`.
- `backend/src/db/migrations-pg/*_scm_vp_delivery_photos.sql`, `backend/src/scm/lib/venture-portal-delivery-photos.ts`,
  `vp-delivery-sofas.ts`, `strip-photo-metadata.ts` and `routes/venture-portal-delivery-photos.ts` — the
  delivery photos; the SQL is executed by `vpDeliveryPhotos.pg.test.ts`. The card:
  `frontend/src/lib/venturePortalDeliveryPhotos.ts`, `pages/VpDeliveryPhotosCard.tsx`,
  `mobile/MobileVpDeliveryPhotosCard.tsx`.
- `backend/src/scm/lib/venture-portal-product-photos.ts` and `model-photo.ts` — the product photos.
- `backend/src/scm/lib/venture-portal-outbox.ts` — sender, taxonomy, reconcile, secret.
- `backend/src/scm/lib/venture-portal-kick.ts` — the request-triggered drain
  middleware; the catalogue, Sales Attending and commission steps ride the same task.
- `backend/src/scm/lib/venture-portal-feed-flag.ts` — switch + company
  scope, cached, fails closed to off.
- `backend/src/scm/routes/venture-portal-feed.ts` — the route surface.
- `frontend/src/lib/venturePortalFeed.ts` — shared logic for both UIs.
- `frontend/src/pages/VenturePortalFeed.tsx` (desktop),
  `frontend/src/mobile/MobileVenturePortalFeed.tsx` (mobile).
- `backend/scripts/check-venture-portal-latency.mjs` — the read-only
  save-to-portal latency measurement.
