# Dates

Canonical reference for every date/timestamp fact in the system: where each one is actually stored, and every other name it answers to. Read before adding, renaming, or "unifying" any date column.

## Rules that must not break

- Read/write the Processing Date through `SO_PROCESSING_DATE_COLUMN` / `SO_PROCESSING_DATE_PAYLOAD_KEY` (`backend/src/scm/shared/so-processing-date.ts`), never a hand-typed literal — a `.mjs` script must use the mirror `backend/scripts/lib/so-processing-date.mjs`, it cannot import the `.ts`.
- Read supplier ETA on a PO through the shared `effectiveDelivery()` helper (`backend/src/scm/shared/effective-delivery.ts`), never recompute it per caller.
- Keep `public.sales_entries.processing_date` (legacy native Sales module) and `public.sales_orders.ac_udf_pdate` (AutoCount's own field) separate from the SCM SO's `processing_date` — different documents, different write paths; renaming any of them breaks a stored-payload replay.
- Consignment Order: a header delivery-date change moves every line, hand-set ones included (last edit wins, as SO; the flag resets), except one already on a live (non-CANCELLED, DRAFT included) Consignment Note (`shared/so-line-freeze.ts`). Keyed on the date actually changing, since the CO page re-sends it on every save.
- PO: a header Delivery Date (`expected_at`) change moves every line's `delivery_date` (header PATCH in `mfg-purchase-orders.ts`), hand-set ones included (last edit wins, as SO; `line_delivery_date_overridden` resets), except one fully received on a GRN (`received_qty >= qty`). A line date edit moves only that line.
- Find the date-coercion helper (`emptyDate` / `dateOrNull`) your own route already imports or declares — there is no shared date-coercion module.
- Deliver Before (`mfg_sales_orders.customer_deliver_by_date`, payload `customerDeliverByDate`) is the customer's latest acceptable delivery day. Information only: optional, FREE on the SO header, never validated, never read by MRP, allocation, board state or AutoCount. PO shows the earliest of its linked SOs (line `so_item_id` or allocation), DO shows its SO's. It reads red only when the planned date is later (`frontend/src/vendor/scm/lib/deliver-before.ts`).

## Gotchas

- The stock allocator (`backend/src/scm/lib/so-stock-allocation.ts`) gates on `processing_date` alone: an SO with no Processing Date claims no stock and stays PENDING. `proceeded_at` is not read for this — don't add it back as a second gate.
- `amended_delivery_date` (the board's reschedule date) has no CONTROLLED lock, no approval, and no cascade — it can be changed from the delivery-planning board in one click even on a processing-locked, already-PO'd order. Treat any board reschedule as unvalidated.
- Logistics/planning reads `amended_delivery_date ?? customer_delivery_date`; MRP and the stock allocator read `line_delivery_date ?? customer_delivery_date` (or `customer_delivery_date` alone) — a board reschedule does not reach production planning, don't assume MRP saw it.
- `delivery_orders` writes `expected_delivery_at` and `customer_delivery_date` from the same source value but both stay independently editable — they can disagree; don't trust one without checking the other.
- The delivery-planning board's synthetic rows (ASSR, DP jobs, project legs) write one leg date into `customer_delivery_date`, `amended_delivery_date`, `effective_delivery_date`, and `processing_date` at once — a synthetic row's "Processing Date" is not a real proceed signal.
- `sales_exemption_expiry` ("Sales Exemption Expiry Date") always equals the SO Delivery Date `customer_delivery_date`: a DB trigger copies it on every write (owner 2026-12-15, migration 20261215T2300). Earlier dates live only in the SO change history.
- AutoCount's field named `SalesExemptionExpiryDate` is where the ERP writes the customer delivery date (not tax exemption) — `sales_exemption_expiry` mirrors the same date, so the AutoCount field of the same name holds.
- `target_date` on `mfg_sales_orders` has no UI writer but is still accepted by four API paths (SO/CO create and PATCH) — treat any value in it as leftover, not intent.
- `eta_arriving_port` is typed `TEXT` while every sibling date column is `DATE`/`TIMESTAMPTZ` — Postgres will not catch a bad value written to it.

## Where the code is

- `backend/src/scm/shared/so-processing-date.ts` — Processing Date naming/alias authority.
- `backend/src/scm/shared/effective-delivery.ts` — shared PO effective-delivery reader.
- `backend/scripts/lib/so-processing-date.mjs` — `.mjs`-safe mirror of the above.
- `backend/src/scm/lib/so-stock-allocation.ts` — stock allocation gate (reads `processing_date`).
- `backend/src/scm/shared/so-field-policy.ts` — CONTROLLED header field policy/lock.
- `backend/src/scm/routes/delivery-planning.ts` — board reads/writes `amended_delivery_date`, synthetic row date fan-out.
- `backend/src/scm/routes/mrp.ts` — supply-side effective-date formula.
- `backend/src/scm/routes/delivery-orders-mfg.ts` — DO date fields and per-route coercion.
- `backend/src/scm/lib/so-deliver-before.ts` — Deliver Before reads for PO / DO (company-scoped).
